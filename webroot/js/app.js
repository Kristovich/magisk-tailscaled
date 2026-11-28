import { call, text, hasBridge, toast as hostToast, moduleInfo } from "./bridge.js";
import * as F from "./format.js";
import { icon } from "./icons.js";

const $ = (s, r = document) => r.querySelector(s);
const esc = F.esc;
const DEFAULT_CONTROL = "https://controlplane.tailscale.com";
const REPO_URL = "https://github.com/Kristovich/magisk-tailscaled";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

const S = {
  data: null, // last good `webui.sh state`
  err: "", // last refresh failure
  tab: "status",
  busy: new Set(), // action keys in flight
  pending: new Map(), // switch key -> optimistic value
  lit: new Map(), // peer id -> {seenAt}
  prevLinks: null, // peer id -> "kind"
  open: new Set(), // expanded peer rows
  filter: "all",
  log: "daemon",
  login: { started: 0, opened: "" },
  ping: new Map(), // peer id -> text
  netcheck: "",
  refreshing: false,
};

/* ---------------- data ---------------- */

const st = () => S.data?.status || null;
const prefs = () => S.data?.prefs || null;
const running = () => !!S.data?.daemon?.running;
const backend = () => st()?.BackendState || (running() ? "NoState" : "");
const self = () => st()?.Self || null;
const peers = () => F.peerList(st());

async function refresh() {
  if (S.refreshing) return;
  S.refreshing = true;
  const r = await call(["state"], { timeoutMs: 15000 });
  S.refreshing = false;
  if (r && r.ok !== false && r.daemon) {
    S.data = r;
    S.err = "";
    const cu = r.prefs?.ControlURL;
    if (cu && cu.replace(/\/+$/, "") !== DEFAULT_CONTROL) try { localStorage.setItem("tsui.controlURL", cu); } catch {}
    trackChanges();
  } else {
    S.err = r?.output || "The backend returned nothing.";
  }
  render();
}

function trackChanges() {
  const now = new Map(peers().map(({ p, l }) => [p.ID, l.kind]));
  if (S.prevLinks) {
    for (const [id, kind] of now) {
      const before = S.prevLinks.get(id);
      const flipped = before === undefined || (before === "offline") !== (kind === "offline") || (before !== kind && (before === "direct" || kind === "direct"));
      if (flipped) S.lit.set(id, { seenAt: 0, from: before });
    }
  }
  for (const id of S.lit.keys()) if (!now.has(id)) S.lit.delete(id);
  S.prevLinks = now;
}

let timer = 0;
function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  const fast = S.login.started && Date.now() - S.login.started < 120000;
  timer = setTimeout(async () => {
    await refresh();
    schedule();
  }, fast ? 1200 : 3000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh().then(schedule);
  else clearTimeout(timer);
});

/* ---------------- actions ---------------- */

async function act(key, fn, { ok, quiet } = {}) {
  if (S.busy.has(key)) return;
  S.busy.add(key);
  render();
  let r;
  try {
    r = await fn();
  } finally {
    S.busy.delete(key);
  }
  if (r && r.ok === false) toast(r.output ? firstLine(r.output) : "That didn't work.");
  else if (ok && !quiet) toast(ok);
  await refresh();
  return r;
}
const firstLine = (s) => String(s).trim().split("\n").filter(Boolean).slice(-1)[0] || String(s);

function setFlags(key, flags, ok) {
  return act(key, () => call(["set", ...flags]), { ok });
}

async function toggle(key, next) {
  const def = SWITCHES[key];
  if (!def) return;
  S.pending.set(key, next);
  await act(`sw:${key}`, () => def.set(next), { ok: def.ok?.(next) });
  S.pending.delete(key);
  render();
}

function advertised() {
  const routes = prefs()?.AdvertiseRoutes || [];
  return {
    exit: routes.includes("0.0.0.0/0") || routes.includes("::/0"),
    subnets: routes.filter((r) => r !== "0.0.0.0/0" && r !== "::/0"),
  };
}

const SWITCHES = {
  dns: {
    t: "Use Tailscale DNS", d: "Resolve MagicDNS names and use your tailnet's DNS settings",
    get: (p) => p?.CorpDNS, set: (v) => call(["set", `--accept-dns=${v}`]),
  },
  routes: {
    t: "Accept subnet routes", d: "Reach networks that other devices share",
    get: (p) => p?.RouteAll, set: (v) => call(["set", `--accept-routes=${v}`]),
  },
  ssh: {
    t: "Tailscale SSH", d: "Let tailnet devices open a root shell here, as your access rules allow",
    get: (p) => p?.RunSSH, set: (v) => call(["set", `--ssh=${v}`]),
  },
  shields: {
    t: "Shields up", d: "Block every incoming tailnet connection",
    get: (p) => p?.ShieldsUp, set: (v) => call(["set", `--shields-up=${v}`]),
  },
  advexit: {
    t: "Offer as exit node", d: "Others can route their internet through this phone once approved",
    get: () => advertised().exit,
    set: (v) => call(["set", `--advertise-exit-node=${v}`, `--advertise-routes=${advertised().subnets.join(",")}`]),
  },
  lan: {
    t: "Allow local network access", d: "Keep reaching devices on your Wi-Fi while traffic goes through the exit node",
    get: (p) => p?.ExitNodeAllowLANAccess, set: (v) => call(["set", `--exit-node-allow-lan-access=${v}`]),
  },
  autostart: {
    t: "Start on boot", d: "Run tailscaled when the phone starts",
    get: () => S.data?.autostart, set: (v) => call(["autostart", v ? "on" : "off"]), needsDaemon: false,
  },
};

async function startLogin() {
  const server = ($("#loginServer")?.value || "").trim();
  const key = ($("#loginKey")?.value || "").trim();
  if (server && !/^https?:\/\/\S+$/.test(server)) return toast("The login server must start with https:// or http://");
  const args = ["login"];
  if (server && server.replace(/\/+$/, "") !== DEFAULT_CONTROL) args.push(`--login-server=${server}`);
  if (key) args.push(`--auth-key=${key}`);
  const host = prefs()?.Hostname;
  if (host && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(host)) args.push(`--hostname=${host}`);
  S.login = { started: Date.now(), opened: "" };
  await act("login", () => call(args));
  schedule();
}

function authUrl() {
  return st()?.AuthURL || S.data?.login?.url || "";
}

async function openUrl(url) {
  const r = await call(["open", url]);
  if (r.ok === false) toast(firstLine(r.output));
}

async function copy(textValue, label) {
  let done = false;
  try {
    await navigator.clipboard.writeText(textValue);
    done = true;
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: textValue });
    ta.style.cssText = "position:fixed;opacity:0";
    document.body.append(ta);
    ta.select();
    try { done = document.execCommand("copy"); } catch {}
    ta.remove();
  }
  toast(done ? `Copied ${label || textValue}` : "Couldn't reach the clipboard");
}

function toast(msg) {
  if (hasBridge() && typeof window.ksu.toast === "function") return hostToast(msg);
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("on");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove("on"), 2600);
}
window.addEventListener("tsui:toast", (e) => toast(e.detail));

function confirmDialog(title, body, okLabel) {
  const d = $("#confirm");
  $("#cfTitle").textContent = title;
  $("#cfBody").textContent = body;
  $("#cfOk").textContent = okLabel;
  d.returnValue = "";
  d.showModal();
  return new Promise((res) => d.addEventListener("close", () => res(d.returnValue === "ok"), { once: true }));
}

/* ---------------- rendering ---------------- */

function render() {
  renderChip();
  renderNav();
  if (S.tab === "status") renderStatus();
  if (S.tab === "peers") renderPeers();
  if (S.tab === "exit") renderExit();
  if (S.tab === "settings") renderSettings();
  autoOpen();
}

function renderChip() {
  const chip = $("#daemonChip");
  let tone = "busy", lbl = "Checking";
  if (!hasBridge()) { tone = "off"; lbl = "No root"; }
  else if (S.busy.has("daemon")) { tone = "busy"; lbl = "Working"; }
  else if (S.data) {
    const b = backend();
    if (!running()) { tone = "off"; lbl = "Stopped"; }
    else if (b === "Running") { tone = "on"; lbl = "Online"; }
    else if (b === "Starting") { tone = "busy"; lbl = "Starting"; }
    else { tone = "off"; lbl = "Offline"; }
  }
  chip.dataset.tone = tone;
  chip.querySelector(".lbl").textContent = lbl;
  chip.setAttribute("aria-label", `Tailscale ${lbl.toLowerCase()}`);
}

const TABS = [
  ["status", "Status", "pass"],
  ["peers", "Peers", "board"],
  ["exit", "Exit node", "exit"],
  ["settings", "Settings", "sliders"],
];
function renderNav() {
  const nav = $("#nav");
  if (!nav.childElementCount) {
    nav.innerHTML = TABS.map(([id, label, ic]) => `<button type="button" data-tab="${id}"><span class="pill">${icon(ic)}</span><span class="lbl">${label}</span></button>`).join("");
  }
  const cur = S.tab === "logs" ? "settings" : S.tab;
  const litWaiting = [...S.lit.values()].some((v) => !v.seenAt);
  for (const b of nav.children) {
    b.toggleAttribute("aria-current", b.dataset.tab === cur);
    if (b.dataset.tab === cur) b.setAttribute("aria-current", "page");
    let badge = b.querySelector(".badge");
    const want = b.dataset.tab === "peers" && litWaiting && cur !== "peers";
    if (want && !badge) b.insertAdjacentHTML("beforeend", '<span class="badge"><span class="sr">, peers changed</span></span>');
    if (!want && badge) badge.remove();
  }
}

/* ----- status ----- */

function passState() {
  if (!hasBridge()) return "nobridge";
  if (!S.data) return S.err ? "error" : "loading";
  if (!running()) return "stopped";
  const b = backend();
  if (b === "Running") return "running";
  if (b === "Starting") return "starting";
  if (b === "NeedsLogin" || (b === "NoState" && prefs()?.LoggedOut)) return "login";
  if (b === "NeedsMachineAuth") return "approval";
  if (b === "Stopped") return "down";
  return "starting";
}

function renderStatus() {
  const mode = passState();
  const host = $("#pass");
  host.innerHTML = passHTML(mode);
  $("#alertSlot").innerHTML = alertsHTML(mode);
  renderQuick(mode);
  const keyEl = $("#loginKey"), srvEl = $("#loginServer");
  if (srvEl && !srvEl.value && renderStatus.server) srvEl.value = renderStatus.server;
  if (keyEl && renderStatus.key) keyEl.value = renderStatus.key;
}
// keep typed login fields across re-renders
document.addEventListener("input", (e) => {
  if (e.target.id === "loginServer") renderStatus.server = e.target.value;
  if (e.target.id === "loginKey") renderStatus.key = e.target.value;
  if (e.target.dataset.field) e.target.dataset.dirty = "1";
});

function passHTML(mode) {
  if (mode === "loading") {
    return `<article class="pass" aria-busy="true"><div class="pass-head"><span class="skel" style="width:40%;height:18px"></span><span class="skel" style="width:90px;height:24px"></span></div>
      <div class="route"><div class="end"><span class="skel" style="width:80%;height:38px;display:block"></span></div><span></span><div class="end"><span class="skel" style="width:70%;height:38px;display:block;margin-left:auto"></span></div></div>
      <div class="segs">${"<div class=seg><span class=skel style='display:block;height:34px'></span></div>".repeat(4)}</div></article>`;
  }
  const s = self();
  const p = prefs() || {};
  const tailnet = st()?.CurrentTailnet?.Name || controlHost(p.ControlURL) || "Tailscale";
  const signedIn = mode === "running" || mode === "down" || mode === "starting";
  const hostname = s && signedIn ? F.shortHost(s.DNSName, s.HostName) : p.Hostname || deviceName();
  const dns = s?.DNSName && signedIn ? s.DNSName.replace(/\.$/, "") : "";
  const ex = exitNode();
  const plist = peers();
  const online = plist.filter((x) => x.l.kind !== "offline").length;
  const litDot = [...S.lit.values()].some((v) => !v.seenAt) ? '<span class="lit"><span class="sr"> (changed)</span></span>' : "";
  const up = mode === "running" && S.data?.daemon?.startedAt ? F.span(Date.now() / 1000 - S.data.daemon.startedAt) : "";
  const ip4 = F.v4(s?.TailscaleIPs);

  const badge = {
    running: ["Connected", ""], starting: ["Connecting", "alert"], login: ["Sign in", "alert"], approval: ["Awaiting approval", "alert"],
    down: ["Disconnected", "muted"], stopped: ["Daemon stopped", "muted"], nobridge: ["No root access", "alert"], error: ["Unreachable", "alert"],
  }[mode];

  const live = mode === "running";
  const toCode = ex ? F.shortHost(ex.DNSName, ex.HostName) : live || mode === "down" ? "Tailnet" : "—";
  const toSub = ex ? (ex.Online ? F.v4(ex.TailscaleIPs) : "exit node offline") : live ? `${online} of ${plist.length} peers online` : "";

  return `<article class="pass" aria-label="This device">
    <header class="pass-head"><span class="tn">${esc(tailnet)}</span><span class="state" data-tone="${badge[1] || ""}">${badge[0]}</span></header>
    <div class="route">
      <div class="end"><span class="flab">From</span><span class="code">${esc(hostname)}</span><span class="sub">${esc(dns)}</span></div>
      <span class="arrow">${icon("arrow")}</span>
      <button class="end" type="button" data-tab="exit" style="border:0;background:none;padding:0;color:inherit;text-align:right" aria-label="Exit node: ${esc(ex ? toCode : "none")}. Change exit node">
        <span class="flab">${ex ? "Exit node" : "To"}</span><span class="code">${esc(toCode)}</span><span class="sub">${esc(toSub)}</span>
      </button>
    </div>
    <div class="segs">
      <div class="seg"><span class="flab">IPv4</span>${ip4 ? `<button class="v mono" type="button" data-copy="${esc(ip4)}" aria-label="Copy ${esc(ip4)}">${esc(ip4)}</button>` : '<span class="v">—</span>'}</div>
      <div class="seg"><span class="flab">Relay</span><span class="v" title="${esc(F.relayName(s?.Relay))}">${esc(signedIn && s?.Relay ? s.Relay.toUpperCase() : "—")}</span></div>
      <button class="seg" type="button" data-tab="peers" style="border-top:0;border-right:0;border-bottom:0;background:none;color:inherit;font:inherit"><span class="flab">Peers</span><span class="v">${live ? `${online}/${plist.length}` : "—"}${live ? litDot : ""}</span></button>
      <div class="seg"><span class="flab">Up</span><span class="v">${esc(up || "—")}</span></div>
    </div>
    ${signedIn && s?.PublicKey && !/^nodekey:0+$/.test(s.PublicKey) ? `<div class="scan">${F.barcode(s.PublicKey)}<span class="key">${esc(s.PublicKey.replace(/^nodekey:/, "").slice(0, 8))}<br>v${esc(S.data?.binary?.version || "")}</span></div>` : ""}
    <div class="perf" aria-hidden="true"></div>
    <div class="stub">${stubHTML(mode)}</div>
  </article>`;
}

function stubHTML(mode) {
  const busy = (k) => (S.busy.has(k) ? ' aria-busy="true" disabled' : "");
  switch (mode) {
    case "nobridge":
      return `<p>This page runs root commands through your root manager. Open it from KernelSU, APatch, MMRL or WebUI X.</p>`;
    case "error":
      return `<p>${esc(S.err)}</p><button class="btn block" type="button" data-act="refresh">Try again</button>`;
    case "stopped":
      return `<p>tailscaled isn't running, so this phone is off the tailnet.</p><button class="btn primary go block" type="button" data-act="daemon:start"${busy("daemon")}>${icon("power", "sm")}Start daemon</button>`;
    case "down":
      return `<button class="btn primary go block" type="button" data-act="up"${busy("updown")}>Connect</button>`;
    case "starting":
      return `<p>Bringing the tunnel up…</p><button class="btn block" type="button" data-act="down"${busy("updown")}>Cancel</button>`;
    case "running":
      return `<button class="btn primary block" type="button" data-act="down"${busy("updown")}>Disconnect</button>`;
    case "approval":
      return `<p>Signed in. An admin needs to approve this device before it can join.</p>
        <button class="btn block" type="button" data-act="open-admin">${icon("link", "sm")}Open admin console</button>`;
    case "login": {
      const url = authUrl();
      const waiting = S.login.started && !url && (S.busy.has("login") || S.data?.login?.pending);
      if (url) {
        return `<p>Finish signing in with this link. The page updates once you approve it.</p>
          <label class="fld"><span class="flab">Sign-in link</span><input class="input mono" readonly value="${esc(url)}" aria-label="Sign-in link"></label>
          <div class="row2"><button class="btn primary go" type="button" data-act="open-auth">${icon("link", "sm")}Open link</button><button class="btn" type="button" data-copy="${esc(url)}" data-copy-label="sign-in link">${icon("copy", "sm")}Copy</button></div>`;
      }
      const err = S.login?.started ? S.data?.login?.error : null;
      let server = prefs()?.ControlURL || "";
      if (!server) try { server = localStorage.getItem("tsui.controlURL") || ""; } catch {}
      return `${err ? `<p>${esc(err)}</p>` : `<p>Sign in to put this phone on your tailnet.</p>`}
        <label class="fld"><span class="flab">Login server</span><input class="input mono" id="loginServer" inputmode="url" autocomplete="off" spellcheck="false" placeholder="${DEFAULT_CONTROL}" value="${esc(server && server !== DEFAULT_CONTROL ? server : "")}"></label>
        <label class="fld"><span class="flab">Auth key (optional)</span><input class="input mono" id="loginKey" type="password" autocomplete="off" spellcheck="false" placeholder="tskey-auth-…"></label>
        <button class="btn primary go block" type="button" data-act="login"${waiting ? ' aria-busy="true" disabled' : busy("login")}>${waiting ? "Waiting for link" : "Sign in"}</button>`;
    }
  }
  return "";
}

function alertsHTML(mode) {
  const out = [];
  const add = (title, body, action = "") =>
    out.push(`<div class="alert" role="note"><span class="glyph">${icon("alert")}</span><div class="msg"><b>${esc(title)}</b>${body ? `<span>${esc(body)}</span>` : ""}</div>${action}</div>`);
  if (S.err && S.data) add("Lost contact with the daemon", S.err, `<div class="act"><button class="btn sm" type="button" data-act="refresh">Retry</button></div>`);
  const health = (st()?.Health || []).filter(Boolean);
  if (mode === "running" && health.length) add(health.length > 1 ? `${health.length} warnings from tailscaled` : "Warning from tailscaled", health[0]);
  const ke = self()?.KeyExpiry;
  if (mode === "running" && ke) {
    const days = (Date.parse(ke) - Date.now()) / 864e5;
    if (days < 7) add(days < 0 ? "Node key expired" : `Node key expires in ${Math.max(1, Math.round(days))} days`, "Renew it or turn off key expiry for this device in the admin console.", `<div class="act"><button class="btn sm" type="button" data-act="open-admin">Open</button></div>`);
  }
  const ex = exitNode();
  if (mode === "running" && ex && !ex.Online) add("Exit node is offline", `${F.shortHost(ex.DNSName, ex.HostName)} isn't reachable, so internet traffic may stall.`, `<div class="act"><button class="btn sm" type="button" data-tab="exit">Change</button></div>`);
  return out.join("");
}

function renderQuick(mode) {
  const p = prefs();
  const keys = ["dns", "routes", "ssh", "shields", "advexit", "autostart"];
  $("#quick").innerHTML = keys.map((k) => switchItem(k, p, mode)).join("");
}

function switchItem(key, p, mode) {
  const def = SWITCHES[key];
  const needs = def.needsDaemon !== false;
  const available = needs ? !!p && mode !== "stopped" : !!S.data;
  const val = S.pending.has(key) ? S.pending.get(key) : !!def.get(p);
  const busy = S.busy.has(`sw:${key}`);
  const id = `sw-${key}`;
  return `<div class="item"${available ? "" : ' aria-disabled="true"'}>
    <div class="txt"><label class="t" for="${id}">${esc(def.t)}</label><span class="d">${esc(def.d)}</span></div>
    <button class="switch" id="${id}" type="button" role="switch" data-switch="${key}" aria-checked="${val}"${busy ? ' aria-busy="true"' : ""}${available && !busy ? "" : " disabled"}></button>
  </div>`;
}

function exitNode() {
  const id = prefs()?.ExitNodeID || st()?.ExitNodeStatus?.ID;
  if (!id) return null;
  return Object.values(st()?.Peer || {}).find((p) => p.ID === id) || { ID: id, HostName: "exit node", Online: !!st()?.ExitNodeStatus?.Online, TailscaleIPs: st()?.ExitNodeStatus?.TailscaleIPs || [] };
}

function controlHost(url) {
  try { return url ? new URL(url).host : ""; } catch { return ""; }
}
function deviceName() {
  return "This phone";
}

/* ----- peers (gate board) ----- */

function renderPeers() {
  const mode = passState();
  const all = peers();
  const filters = {
    all: () => true,
    online: (x) => x.l.kind !== "offline",
    exit: (x) => x.p.ExitNodeOption,
    offline: (x) => x.l.kind === "offline",
  };
  const list = all.filter(filters[S.filter]);
  const online = all.filter((x) => x.l.kind !== "offline").length;
  $("#peersTitle").innerHTML = `Peers <small>${mode === "running" ? `${online} of ${all.length} online` : ""}</small>`;
  for (const b of $("#peerFilters").children) b.setAttribute("aria-pressed", String(b.dataset.filter === S.filter));

  const empty = $("#peerEmpty");
  if (mode !== "running") {
    empty.hidden = false;
    empty.innerHTML = `<b>Not connected</b>Connect on the Status tab to see your tailnet's devices.`;
  } else if (!list.length) {
    empty.hidden = false;
    empty.innerHTML = all.length ? `<b>Nothing matches</b>No peers fit this filter right now.` : `<b>Only this phone so far</b>Devices you add to the tailnet show up here.`;
  } else empty.hidden = true;

  const now = Date.now();
  for (const [id, v] of S.lit) {
    if (!document.hidden && !v.seenAt) v.seenAt = now;
    else if (v.seenAt && now - v.seenAt > 6000) S.lit.delete(id);
  }
  reconcile($("#peerRows"), mode === "running" ? list : [], (x) => x.p.ID, peerRow, updatePeerRow);
}

function peerRow() {
  const el = document.createElement("div");
  el.className = "br";
  el.setAttribute("role", "listitem");
  return el;
}

function updatePeerRow(el, { p, l }) {
  const name = F.shortHost(p.DNSName, p.HostName);
  const ip = F.v4(p.TailscaleIPs);
  const open = S.open.has(p.ID);
  const ex = exitNode();
  const isExit = ex && ex.ID === p.ID;
  const meta = [F.osName(p.OS), p.ExitNodeOption ? "exit node" : "", (p.Tags || []).join(" ")].filter(Boolean).join(", ");
  const sig = JSON.stringify([name, ip, l, open, isExit, meta, S.lit.has(p.ID), S.ping.get(p.ID), S.busy.has(`exit:${p.ID}`), open && [p.RxBytes, p.TxBytes, p.CurAddr]]);
  el.dataset.online = String(l.kind !== "offline");
  el.dataset.lit = String(S.lit.has(p.ID));
  if (el._sig === sig) return;
  el._sig = sig;
  const lit = S.lit.get(p.ID);
  const KIND = { direct: "Direct", relay: "Relay", idle: "Idle", offline: "Offline" };
  const was = lit ? (lit.from ? `was ${KIND[lit.from]}` : "new") : "";
  const status = lit ? `<span class="now">Now ${esc(isExit ? "Exit" : KIND[l.kind])}</span>` : isExit ? `<span class="now">Exit</span>` : esc(l.label);
  const statusSub = lit ? was : isExit ? l.label : l.sub;
  el.innerHTML = `<button class="br-main" type="button" data-peer="${esc(p.ID)}" aria-expanded="${open}">
      <span class="host">${esc(name)}<small>${esc(meta)}</small></span>
      <span class="addr">${esc(ip)}</span>
      <span class="st">${status}<small>${esc(statusSub)}</small>${lit ? `<span class="sr">, changed, ${esc(was)}</span>` : ""}</span>
    </button>
    ${open ? peerDetail(p, l, isExit) : ""}`;
}

function peerDetail(p, l, isExit) {
  const ip4 = F.v4(p.TailscaleIPs), ip6 = F.v6(p.TailscaleIPs);
  const rows = [
    ["MagicDNS", p.DNSName?.replace(/\.$/, "")],
    ["IPv4", ip4], ["IPv6", ip6],
    ["Path", l.kind === "direct" ? p.CurAddr : l.kind === "relay" ? `DERP ${F.relayName(p.Relay)}` : l.kind === "idle" ? `No active session, home relay ${F.relayName(p.Relay)}` : ""],
    ["Traffic", p.RxBytes || p.TxBytes ? `${F.bytes(p.RxBytes)} in, ${F.bytes(p.TxBytes)} out` : ""],
    ["Last seen", l.kind === "offline" ? F.ago(p.LastSeen) : ""],
    ["Routes", (p.PrimaryRoutes || []).join(", ")],
    ["System", F.osName(p.OS)],
  ].filter(([, v]) => v);
  const ping = S.ping.get(p.ID);
  return `<div class="br-detail">
    <dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd${/^(IPv|Path)/.test(k) ? ' class="mono"' : ""}>${esc(v)}</dd>`).join("")}</dl>
    <div class="acts">
      ${ip4 ? `<button class="btn sm" type="button" data-copy="${esc(ip4)}">${icon("copy", "sm")}Copy IP</button>` : ""}
      ${l.kind !== "offline" ? `<button class="btn sm" type="button" data-act="ping" data-id="${esc(p.ID)}" data-ip="${esc(ip4)}"${S.busy.has(`ping:${p.ID}`) ? ' aria-busy="true" disabled' : ""}>Ping</button>` : ""}
      ${p.ExitNodeOption && !isExit && p.Online ? `<button class="btn sm" type="button" data-act="use-exit" data-id="${esc(p.ID)}" data-ip="${esc(ip4)}">Use as exit node</button>` : ""}
    </div>
    ${ping ? `<pre class="out">${esc(ping)}</pre>` : ""}
  </div>`;
}

/** Keyed list update with FLIP moves, so reranked rows travel instead of jumping. */
function reconcile(container, items, keyOf, create, update) {
  const before = new Map();
  const existing = new Map();
  for (const el of container.children) {
    existing.set(el.dataset.key, el);
    before.set(el.dataset.key, el.getBoundingClientRect().top);
  }
  items.forEach((it, i) => {
    const k = keyOf(it);
    let el = existing.get(k);
    if (!el) {
      el = create(it);
      el.dataset.key = k;
    }
    existing.delete(k);
    update(el, it);
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
  });
  for (const el of existing.values()) el.remove();
  if (reduceMotion.matches) return;
  for (const el of container.children) {
    const was = before.get(el.dataset.key);
    if (was === undefined) continue;
    const dy = was - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) el.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(0.22,1,0.36,1)" });
  }
}

/* ----- exit node ----- */

function renderExit() {
  const mode = passState();
  const p = prefs();
  const ex = exitNode();
  const candidates = peers().filter((x) => x.p.ExitNodeOption);
  const busyAny = [...S.busy].some((k) => k.startsWith("exit:"));
  const none = `<button class="item tap" type="button" role="radio" aria-checked="${!ex}" data-act="use-exit" data-id="" ${busyAny || mode !== "running" ? "disabled" : ""}>
      <span class="radio"></span><span class="txt"><span class="t">None</span><span class="d">Internet traffic leaves this phone directly. Tailnet traffic is unaffected.</span></span></button>`;
  const rows = candidates.map(({ p: n, l }) => {
    const on = ex && ex.ID === n.ID;
    const name = F.shortHost(n.DNSName, n.HostName);
    const desc = n.Online
      ? `<span class="mono">${esc(F.v4(n.TailscaleIPs))}</span><span>${esc(l.kind === "relay" ? `Relayed via ${F.relayName(n.Relay)}` : l.label)}</span>`
      : `<span>Offline${F.ago(n.LastSeen) ? `, last seen ${esc(F.ago(n.LastSeen))}` : ""}</span>`;
    return `<button class="item tap" type="button" role="radio" aria-checked="${!!on}" data-act="use-exit" data-id="${esc(n.ID)}" data-ip="${esc(F.v4(n.TailscaleIPs))}" ${(!n.Online && !on) || busyAny || mode !== "running" ? "disabled" : ""}>
      <span class="radio"></span><span class="txt"><span class="t">${esc(name)}${S.busy.has(`exit:${n.ID}`) ? " …" : ""}</span><span class="d meta">${desc}</span></span></button>`;
  });
  let body = none + rows.join("");
  if (mode === "running" && !candidates.length) {
    body += `<div class="empty"><b>No exit nodes yet</b>A device offers itself with <span class="mono">tailscale set --advertise-exit-node</span>, then an admin approves it.</div>`;
  }
  if (mode !== "running") body = `<div class="empty"><b>Not connected</b>Connect on the Status tab to choose an exit node.</div>`;
  $("#exitList").innerHTML = body;
  $("#exitOpts").innerHTML = switchItem("lan", p, mode);
}

/* ----- settings ----- */

function renderSettings() {
  const mode = passState();
  const p = prefs() || {};
  const s = self();
  const users = st()?.User || {};
  const me = s ? users[s.UserID] : null;
  const kv = (t, d, mono) => `<div class="item"><div class="txt"><span class="d">${esc(t)}</span><span class="t${mono ? " mono" : ""}">${esc(d || "—")}</span></div></div>`;
  $("#acct").innerHTML = [
    kv("Signed in as", me?.LoginName || (mode === "login" ? "Not signed in" : "")),
    kv("Tailnet", st()?.CurrentTailnet?.Name),
    kv("Login server", prefs() ? p.ControlURL || DEFAULT_CONTROL : "", true),
  ].join("");
  const canAct = running() && mode !== "stopped";
  $("#acctActs").innerHTML = `<div class="row2" style="display:flex;gap:8px;margin-top:8px">
      ${mode === "login" ? `<button class="btn primary go" style="flex:1" type="button" data-tab="status">Sign in</button>` : `<button class="btn" style="flex:1" type="button" data-act="open-admin"${prefs() ? "" : " disabled"}>${icon("link", "sm")}Admin console</button>`}
      ${mode === "login" ? "" : `<button class="btn danger" style="flex:1" type="button" data-act="logout"${canAct ? "" : " disabled"}${S.busy.has("logout") ? ' aria-busy="true"' : ""}>Log out</button>`}
    </div>`;

  const dev = $("#device");
  if (!dev.childElementCount) {
    dev.innerHTML = `
      <div class="formblock"><label class="t" for="fHost">Device name</label><span class="d" id="fHostD">How this phone appears in the tailnet and MagicDNS.</span>
        <div class="form-row"><input class="input" id="fHost" data-field="hostname" autocomplete="off" spellcheck="false" autocapitalize="off"><button class="btn" type="button" data-act="save-host">Save</button></div></div>
      <div class="formblock"><label class="t" for="fRoutes">Share subnets</label><span class="d">Advertise networks this phone can reach, comma separated. An admin approves them.</span>
        <div class="form-row"><input class="input mono" id="fRoutes" data-field="routes" placeholder="192.168.1.0/24" autocomplete="off" spellcheck="false" autocapitalize="off"><button class="btn" type="button" data-act="save-routes">Save</button></div></div>`;
  }
  fill($("#fHost"), p.Hostname || (s && s.DNSName ? F.shortHost(s.DNSName, s.HostName) : ""));
  const dnsName = s?.DNSName?.replace(/\.$/, "");
  $("#fHostD").textContent = dnsName && mode !== "login" ? `Appears as ${dnsName}. Your control server can override this.` : "How this phone appears in the tailnet and MagicDNS.";
  fill($("#fRoutes"), advertised().subnets.join(", "));
  for (const b of dev.querySelectorAll("button")) {
    b.disabled = !prefs() || S.busy.has(b.dataset.act);
    b.toggleAttribute("aria-busy", S.busy.has(b.dataset.act));
  }
  for (const i of dev.querySelectorAll("input")) i.disabled = !prefs();

  const run = running();
  const bin = S.data?.binary;
  $("#daemon").innerHTML = `${switchItem("autostart", p, mode)}
    <div class="item"><div class="txt"><span class="t">tailscaled ${esc(bin?.version || "")}</span><span class="d">${run ? `Running${S.data?.daemon?.pid ? ` as PID ${S.data.daemon.pid}` : ""}${S.data?.daemon?.startedAt ? `, up ${F.span(Date.now() / 1000 - S.data.daemon.startedAt)}` : ""}` : "Stopped"}</span></div></div>
    <div class="item"><div class="txt" style="display:flex;gap:8px">
      ${run ? `<button class="btn sm" type="button" data-act="daemon:restart"${S.busy.has("daemon") ? " disabled" : ""}>Restart</button><button class="btn sm danger" type="button" data-act="daemon:stop"${S.busy.has("daemon") ? " disabled" : ""}>Stop</button>`
        : `<button class="btn sm primary go" type="button" data-act="daemon:start"${S.busy.has("daemon") ? ' aria-busy="true" disabled' : ""}>Start</button>`}
    </div></div>`;

  $("#diag").innerHTML = `
    <button class="item tap" type="button" data-act="logs"><span class="txt"><span class="t">Logs</span><span class="d">Daemon output and service history</span></span>${icon("chevron")}</button>
    <button class="item tap" type="button" data-act="netcheck"${run ? "" : " disabled"}${S.busy.has("netcheck") ? ' aria-busy="true"' : ""}><span class="txt"><span class="t">Network check</span><span class="d">${S.busy.has("netcheck") ? "Measuring relay latency…" : "UDP, NAT type and latency to each relay"}</span></span>${icon("chevron")}</button>`;
  $("#netcheckOut").innerHTML = S.netcheck ? `<pre class="out" style="margin-top:8px">${esc(S.netcheck)}</pre>` : "";

  const mi = moduleInfo();
  const mv = S.data?.module?.version || mi?.version || "";
  $("#about").innerHTML = `
    <div class="item"><div class="txt"><span class="t">Magisk Tailscaled ${esc(mv)}</span><span class="d">Module by anasfanani, WebUI fork by Kristovich</span></div></div>
    <button class="item tap" type="button" data-act="open-repo"><span class="txt"><span class="t">Source code</span><span class="d mono">github.com/Kristovich/magisk-tailscaled</span></span>${icon("link")}</button>`;
  $("#foot").textContent = "Not affiliated with Tailscale Inc. Tailscale is a trademark of Tailscale Inc.";
}

function fill(input, value) {
  if (!input || document.activeElement === input || input.dataset.dirty) return;
  input.value = value || "";
}

/* ----- logs ----- */

async function loadLog() {
  const out = $("#logOut");
  $("#logHint").textContent = S.log === "daemon" ? "Last 300 lines of tailscaled's own output." : "Start, stop and boot events from the module's service script.";
  for (const b of document.querySelectorAll("[data-log]")) b.setAttribute("aria-pressed", String(b.dataset.log === S.log));
  out.textContent = "Loading…";
  const r = await text(["log", S.log, "300"], { timeoutMs: 15000 });
  out.textContent = r.text || (r.ok ? "The log is empty." : "Couldn't read the log.");
  out.scrollTop = out.scrollHeight;
}

/* ---------------- navigation & events ---------------- */

function go(tab, push = true) {
  if (!["status", "peers", "exit", "settings", "logs"].includes(tab)) tab = "status";
  S.tab = tab;
  for (const v of document.querySelectorAll(".view")) v.classList.toggle("on", v.id === `v-${tab}`);
  $("#topbar").hidden = tab === "logs";
  if (push && location.hash.slice(1) !== tab) history.pushState(null, "", `#${tab}`);
  window.scrollTo(0, 0);
  render();
  if (tab === "logs") loadLog();
}
window.addEventListener("popstate", () => go(location.hash.slice(1) || "status", false));

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, [data-tab]");
  if (!t || t.disabled) return;
  const d = t.dataset;

  if (d.tab) return go(d.tab);
  if (d.copy) return copy(d.copy, d.copyLabel);
  if (d.filter) { S.filter = d.filter; return renderPeers(); }
  if (d.log) { S.log = d.log; return loadLog(); }
  if (d.switch) return toggle(d.switch, t.getAttribute("aria-checked") !== "true");
  if (d.peer) {
    S.open.has(d.peer) ? S.open.delete(d.peer) : S.open.add(d.peer);
    S.lit.delete(d.peer);
    return renderPeers();
  }

  switch (d.act) {
    case "refresh": return refresh();
    case "up": return act("updown", () => call(["up"]), { ok: "Connected" });
    case "down": return act("updown", () => call(["down"]), { ok: "Disconnected" });
    case "daemon:start": return act("daemon", () => call(["daemon", "start"], { timeoutMs: 40000 }), { ok: "Daemon started" });
    case "daemon:restart": return act("daemon", () => call(["daemon", "restart"], { timeoutMs: 40000 }), { ok: "Daemon restarted" });
    case "daemon:stop":
      if (await confirmDialog("Stop tailscaled?", "This phone leaves the tailnet until you start the daemon again. Anything reaching it over Tailscale, like SSH or ADB, disconnects.", "Stop daemon"))
        return act("daemon", () => call(["daemon", "stop"], { timeoutMs: 40000 }), { ok: "Daemon stopped" });
      return;
    case "login": return startLogin();
    case "reauth":
      go("status");
      S.login = { started: Date.now(), opened: "" };
      return act("login", () => call(["login", ...(prefs()?.ControlURL && prefs().ControlURL !== DEFAULT_CONTROL ? [`--login-server=${prefs().ControlURL}`] : [])]));
    case "open-auth": {
      const url = authUrl();
      if (url) { S.login.opened = url; return openUrl(url); }
      return;
    }
    case "open-admin": {
      const base = prefs()?.ControlURL || DEFAULT_CONTROL;
      return openUrl(base.replace(/\/+$/, "") === DEFAULT_CONTROL ? "https://login.tailscale.com/admin/machines" : base);
    }
    case "logout":
      if (await confirmDialog("Log out of Tailscale?", "This expires this phone's node key. You'll need to sign in again, and it may get a new IP address.", "Log out"))
        return act("logout", () => call(["logout"], { timeoutMs: 30000 }), { ok: "Logged out" });
      return;
    case "use-exit": {
      const id = d.id;
      const flag = id ? `--exit-node=${d.ip}` : "--exit-node=";
      const name = id ? F.shortHost(st()?.Peer && Object.values(st().Peer).find((x) => x.ID === id)?.DNSName, "") : "";
      return act(`exit:${id || "none"}`, () => call(["set", flag]), { ok: id ? `Exit node: ${name || d.ip}` : "Exit node off" });
    }
    case "ping": {
      const id = d.id;
      S.ping.set(id, "Pinging…");
      S.busy.add(`ping:${id}`);
      renderPeers();
      const r = await text(["ping", d.ip], { timeoutMs: 20000 });
      S.busy.delete(`ping:${id}`);
      S.ping.set(id, r.text || "No reply.");
      return renderPeers();
    }
    case "save-host": {
      const v = $("#fHost").value.trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(v)) return toast("Use letters, digits and hyphens, up to 63 characters");
      delete $("#fHost").dataset.dirty;
      return setFlags("save-host", [`--hostname=${v}`], `Device name set to ${v}`);
    }
    case "save-routes": {
      const list = $("#fRoutes").value.split(/[\s,]+/).filter(Boolean);
      const bad = list.find((r) => !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(r));
      if (bad) return toast(`${bad} isn't a CIDR range like 192.168.1.0/24`);
      delete $("#fRoutes").dataset.dirty;
      return setFlags("save-routes", [`--advertise-routes=${list.join(",")}`, `--advertise-exit-node=${advertised().exit}`], list.length ? "Subnets shared" : "Stopped sharing subnets");
    }
    case "netcheck": {
      S.busy.add("netcheck");
      renderSettings();
      const r = await text(["netcheck"], { timeoutMs: 30000 });
      S.busy.delete("netcheck");
      S.netcheck = r.text || "No output.";
      return renderSettings();
    }
    case "logs": return go("logs");
    case "logs-refresh": return loadLog();
    case "back": return history.length > 1 ? history.back() : go("settings");
    case "open-repo": return openUrl(REPO_URL);
  }
});

// auto-open the sign-in link once it appears, then keep the button for retries
function autoOpen() {
  const url = authUrl();
  if (S.login.started && url && S.login.opened !== url && passState() === "login") {
    S.login.opened = url;
    openUrl(url);
  }
  if (S.login.started && passState() === "running") {
    S.login = { started: 0, opened: "" };
    toast("Signed in");
  }
}

/* ---------------- boot ---------------- */

$("#logsBack").innerHTML = icon("back");
$("#logsReload").innerHTML = icon("refresh");
go(location.hash.slice(1) || "status", false);
if (hasBridge()) refresh().then(schedule);
