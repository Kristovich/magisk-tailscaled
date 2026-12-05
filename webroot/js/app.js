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
  serve: { cfg: null, err: "", loaded: false }, // last `webui.sh serve status`
  sv: { proto: "", open: new Set(), err: "" }, // serve form + expanded rows
  dv: { open: new Set(), err: "", rn: new Map() }, // shared folders: expanded rows, form error, typed renames
  adb: { st: null, err: "", at: 0, want: null }, // last `webui.sh adb status`; want = switch value while a call runs
  up: { st: null, rel: null, checking: false, job: false, result: null }, // `update status`, latest GitHub release, own job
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
  if (S.tab === "serve") await loadServe();
  if (S.tab === "settings" && Date.now() - S.adb.at > 10000) await loadAdb();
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

async function act(key, fn, { ok, quiet, quietErr } = {}) {
  if (S.busy.has(key)) return;
  S.busy.add(key);
  render();
  let r;
  try {
    r = await fn();
  } finally {
    S.busy.delete(key);
  }
  if (r && r.ok === false && !quietErr) toast(r.output ? firstLine(r.output) : "That didn't work.");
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
  if (S.tab === "serve") renderServe();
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
  ["serve", "Serve", "serve"],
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

/* ----- serve ----- */

async function loadServe() {
  if (!running()) {
    S.serve = { cfg: null, err: "", loaded: true };
    return;
  }
  const r = await call(["serve", "status"], { timeoutMs: 15000 });
  S.serve = r.ok ? { cfg: r.config || {}, err: "", loaded: true } : { cfg: S.serve.cfg, err: r.output || "Couldn't read the serve config.", loaded: true };
}

const httpsReady = () => !!(st()?.CertDomains?.length || self()?.CapMap?.https !== undefined);
const selfDNS = () => self()?.DNSName?.replace(/\.$/, "") || "";

/** Flatten a ServeConfig into one row per (port, path). */
function serveEntries(cfg) {
  const out = [];
  if (!cfg) return out;
  const web = cfg.Web || {};
  for (const [port, h] of Object.entries(cfg.TCP || {})) {
    if (h.HTTPS || h.HTTP) {
      const proto = h.HTTPS ? "https" : "http";
      const hostport = Object.keys(web).find((hp) => hp.endsWith(`:${port}`));
      const host = hostport ? hostport.replace(/:\d+$/, "") : selfDNS();
      const portPart = (proto === "https" && port === "443") || (proto === "http" && port === "80") ? "" : `:${port}`;
      for (const [path, hd] of Object.entries(web[hostport]?.Handlers || {})) {
        const [kind, verb, target] = hd.Proxy ? ["Proxy to", "proxies to", hd.Proxy.replace(/^http:\/\/(127\.0\.0\.1|localhost)(?=:)/, "localhost")] : hd.Path ? ["Files from", "serves files from", hd.Path] : hd.Text ? ["Text", "serves the text", hd.Text] : ["Handler", "is in use", ""];
        out.push({ key: `${proto}:${port}${path}`, proto, port, path, url: `${proto}://${host}${portPart}${path}`, kind, verb, target, funnel: !!cfg.AllowFunnel?.[hostport] });
      }
    } else if (h.TCPForward) {
      out.push({ key: `tcp:${port}`, proto: h.TerminateTLS ? "tls-terminated-tcp" : "tcp", port, path: "", url: `${selfDNS()}:${port}`, kind: "Forwards to", verb: "forwards to", target: h.TCPForward, funnel: false });
    }
  }
  return out.sort((a, b) => a.port - b.port || a.path.localeCompare(b.path));
}

const PROTO_LABEL = { https: "HTTPS", http: "HTTP", tcp: "TCP", "tls-terminated-tcp": "TLS" };

function renderServe() {
  const mode = passState();
  const live = mode === "running";
  const list = live ? serveEntries(S.serve.cfg) : [];
  $("#serveTitle").innerHTML = `Serve <small>${live && S.serve.cfg ? (list.length ? `${list.length} shared` : "") : ""}</small>`;

  const empty = $("#serveEmpty");
  if (!live) {
    empty.hidden = false;
    empty.innerHTML = `<b>Not connected</b>Connect on the Status tab to share services from this phone.`;
  } else if (!S.serve.loaded) {
    empty.hidden = false;
    empty.innerHTML = `<b>Reading serve config</b>`;
  } else if (S.serve.err && !S.serve.cfg) {
    empty.hidden = false;
    empty.innerHTML = `<b>Couldn't read the serve config</b>${esc(firstLine(S.serve.err))}`;
  } else if (!list.length) {
    empty.hidden = false;
    empty.innerHTML = `<b>Nothing shared yet</b>Pick a local port or folder below and it gets an address on your tailnet.`;
  } else empty.hidden = true;

  for (const k of S.sv.open) if (!list.some((e) => e.key === k)) S.sv.open.delete(k);
  reconcile($("#serveRows"), list, (e) => e.key, serveRow, updateServeRow);

  $("#serveAll").innerHTML = list.length > 1
    ? `<div class="sv-all"><button class="btn sm danger" type="button" data-act="serve-reset"${S.busy.has("serve-reset") ? ' aria-busy="true" disabled' : ""}>Stop serving everything</button></div>` : "";

  renderServeForm(live);
  renderDrive(live);
}

function serveRow() {
  const el = document.createElement("div");
  el.className = "br";
  el.setAttribute("role", "listitem");
  return el;
}

function updateServeRow(el, e) {
  const open = S.sv.open.has(e.key);
  const busy = S.busy.has(`serve-rm:${e.key}`);
  const sig = JSON.stringify([e, open, busy]);
  if (el._sig === sig) return;
  el._sig = sig;
  const ip4 = F.v4(self()?.TailscaleIPs);
  const tcp = e.proto.includes("tcp");
  const alt = tcp && ip4 ? `${ip4}:${e.port}` : "";
  el.innerHTML = `<button class="sv-row br-main" type="button" data-serve="${esc(e.key)}" aria-expanded="${open}">
      <span class="gate">${esc(e.port)}<small>${PROTO_LABEL[e.proto]}</small></span>
      <span class="where"><span class="u">${esc(e.url)}</span><small>${esc(e.kind)} ${esc(e.target)}${e.funnel ? `<span class="pub">Public</span>` : ""}</small></span>
    </button>
    ${open ? `<div class="br-detail">
      ${tcp ? (alt ? `<dl class="kv sv-kv"><dt>By IP</dt><dd class="mono">${esc(alt)}</dd></dl>` : "") : `<p class="sv-note">Open it by this name. Websites are matched by name, so the bare IP address gets a 404.</p>`}
      ${e.funnel ? `<p class="sv-note">Funnel is on: anyone on the internet can reach this address. Turn it off with <span class="mono">tailscale funnel</span>.</p>` : ""}
      <div class="acts">
        <button class="btn sm" type="button" data-copy="${esc(e.url)}" data-copy-label="address">${icon("copy", "sm")}Copy address</button>
        <button class="btn sm danger" type="button" data-act="serve-rm" data-key="${esc(e.key)}"${busy ? ' aria-busy="true" disabled' : ""}>Stop serving</button>
      </div>
    </div>` : ""}`;
}

const SV_HELP = {
  https: (ready) => ready ? `Served over HTTPS with a certificate for ${selfDNS() || "this phone"}.` : "Needs HTTPS certificates, which this tailnet hasn't turned on. Enable HTTPS in the admin console, or use HTTP.",
  http: () => "Plain HTTP. Traffic is still encrypted end to end inside the tailnet.",
  tcp: () => "Forward raw TCP, for SSH, databases or anything that isn't a website.",
};
const SV_DEFAULT_PORT = { https: "443", http: "80", tcp: "" };

function renderServeForm(live) {
  const form = $("#serveForm");
  const ready = httpsReady();
  if (!S.sv.proto) S.sv.proto = ready ? "https" : "http";
  const proto = S.sv.proto;
  const web = proto !== "tcp";
  if (!form.childElementCount) {
    form.innerHTML = `
      <div class="seg-ctl" role="group" aria-label="Protocol">
        <button type="button" data-svproto="https" aria-pressed="false">HTTPS</button>
        <button type="button" data-svproto="http" aria-pressed="false">HTTP</button>
        <button type="button" data-svproto="tcp" aria-pressed="false">TCP</button>
      </div>
      <span class="d sv-help" id="svHelp"></span>
      <div class="sv-grid">
        <label class="fld"><span class="flab">Tailnet port</span><input class="input mono" id="svPort" data-field="svport" inputmode="numeric" autocomplete="off" maxlength="5"></label>
        <label class="fld" id="svPathF"><span class="flab">Path</span><input class="input mono" id="svPath" data-field="svpath" placeholder="/" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
      </div>
      <label class="fld"><span class="flab">Local service</span><input class="input mono" id="svTarget" data-field="svtarget" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
      <span class="d" id="svTargetD"></span>
      <p class="sv-preview" id="svPreview" aria-live="polite"></p>
      <button class="btn primary go block" type="button" data-act="serve-add">Start serving</button>`;
  }
  for (const b of form.querySelectorAll("[data-svproto]")) b.setAttribute("aria-pressed", String(b.dataset.svproto === proto));
  $("#svHelp").textContent = SV_HELP[proto](ready);
  $("#svPathF").hidden = !web;
  const port = $("#svPort");
  if (!port.dataset.dirty && document.activeElement !== port) port.value = SV_DEFAULT_PORT[proto];
  port.placeholder = web ? SV_DEFAULT_PORT[proto] : "2222";
  $("#svTarget").placeholder = web ? "8080" : "localhost:22";
  $("#svTargetD").textContent = web
    ? "A local port (8080), an address (localhost:3000), a URL, or the full path of a file or folder."
    : "A local port or host:port, like 22 or localhost:5432.";
  updateServePreview();
  const busy = S.busy.has("serve-add");
  for (const el of form.querySelectorAll("button, input")) el.disabled = !live || (busy && el.tagName === "BUTTON");
  const go = form.querySelector('[data-act="serve-add"]');
  go.toggleAttribute("aria-busy", busy);
  form.setAttribute("aria-disabled", String(!live));

  const err = S.sv.err;
  const url = err && (err.match(/https:\/\/\S+/) || [])[0];
  $("#serveErr").innerHTML = err
    ? `<div class="alert" role="alert"><span class="glyph">${icon("alert")}</span><div class="msg"><b>Couldn't start serving</b><span>${esc(serveErrText(err))}</span></div>${url ? `<div class="act"><button class="btn sm" type="button" data-act="serve-open" data-url="${esc(url)}">Open</button></div>` : ""}</div>`
    : "";
}

function updateServePreview() {
  const el = $("#svPreview");
  if (!el) return;
  const proto = S.sv.proto;
  const port = ($("#svPort")?.value || "").trim();
  const path = normPath($("#svPath")?.value || "");
  const host = selfDNS();
  if (!host || !/^\d{1,5}$/.test(port)) { el.textContent = ""; return; }
  const def = (proto === "https" && port === "443") || (proto === "http" && port === "80");
  const addr = proto === "tcp" ? `${host}:${port}` : `${proto}://${host}${def ? "" : `:${port}`}${path || "/"}`;
  el.innerHTML = `Reachable at <span class="mono">${esc(addr)}</span>`;
}
document.addEventListener("input", (e) => {
  if (e.target.id?.startsWith("sv")) { S.sv.err = ""; $("#serveErr").innerHTML = ""; updateServePreview(); }
});

const normPath = (p) => {
  p = p.trim();
  if (!p || p === "/") return "";
  return p.startsWith("/") ? p : `/${p}`;
};

function serveErrText(out) {
  const lines = String(out).split("\n").map((l) => l.trim()).filter((l) => l && !/^try `tailscale/.test(l));
  const all = lines.join(" ");
  if (/501 Not Implemented/.test(all)) return "This control server doesn't issue HTTPS certificates. Use HTTP instead; tailnet traffic is encrypted either way.";
  let m = all.match(/already serving web on (\d+)/);
  if (m) return `Port ${m[1]} already serves a website. Pick another port, or stop that one first.`;
  m = all.match(/already serving TCP on (\d+)/i);
  if (m) return `Port ${m[1]} already forwards TCP. Pick another port, or stop that one first.`;
  if (/invalid path/.test(all)) return "tailscaled can't open that file or folder. Check the full path. For shared storage, try /data/media/0/… if /sdcard/… fails.";
  if (/https:\/\//.test(all) && /HTTPS|certificate/i.test(all)) return "HTTPS certificates aren't enabled for this tailnet yet. Open the link to turn them on, then try again.";
  return (lines.find((l) => /^error/i.test(l)) || lines[lines.length - 1] || "tailscale serve failed").replace(/^error:\s*/i, "");
}

async function serveAdd() {
  const proto = S.sv.proto;
  const port = $("#svPort").value.trim();
  const path = proto === "tcp" ? "" : normPath($("#svPath").value);
  let target = $("#svTarget").value.trim();
  if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) return toast("Pick a tailnet port from 1 to 65535");
  if (path && !/^\/[A-Za-z0-9._~/-]*$/.test(path)) return toast("Paths use letters, digits and . _ ~ / -");
  if (!target) return toast("Enter the local port, address or folder to share");
  if (/\s/.test(target) || target.startsWith("-")) return toast(`${target} isn't a port, address or folder`);
  if (proto === "tcp" && !/^(tcp:\/\/)?([A-Za-z0-9.-]+:)?\d{1,5}$/.test(target)) return toast("For TCP, enter a port or host:port, like localhost:22");
  if (proto === "tcp" && !target.startsWith("tcp://")) target = `tcp://${/^\d+$/.test(target) ? `localhost:${target}` : target}`;
  const existing = serveEntries(S.serve.cfg).find((e) => e.port === port && (proto === "tcp" ? e.proto.includes("tcp") : !e.proto.includes("tcp") && e.path.replace(/\/$/, "") === path.replace(/\/$/, "")));
  if (existing && !(await confirmDialog(`Replace port ${port}?`, `${existing.url} already ${existing.verb} ${existing.target}. Starting this replaces it.`, "Replace"))) return;
  const args = ["serve", "add", `--proto=${proto}`, `--port=${port}`];
  if (path) args.push(`--path=${path}`);
  args.push(`--target=${target}`);
  S.sv.err = "";
  const r = await act("serve-add", () => call(args, { timeoutMs: 40000 }), { quiet: true, quietErr: true });
  if (r && r.ok === false) {
    S.sv.err = r.output || "tailscale serve failed";
    renderServe();
  } else if (r) {
    toast(`Serving on port ${port}`);
    for (const id of ["svPort", "svPath", "svTarget"]) { const i = $(`#${id}`); delete i.dataset.dirty; i.value = ""; }
    renderServe();
  }
}

/* ----- shared folders (Taildrive) ----- */

const driveShares = () => [...(prefs()?.DriveShares || [])].sort((a, b) => a.name.localeCompare(b.name));
const canShare = () => self()?.CapMap?.["drive:share"] !== undefined;
/** tailscale's share-name rule (drive.NormalizeShareName): lowercase a-z 0-9 _ ( ) and space. */
const driveName = (v) => v.trim().toLowerCase();
const validDriveName = (n) => /^[a-z0-9_() ]+$/.test(n);
/** A share name suggested from a folder path: its last part, with other characters as _. */
const nameFromPath = (p) => (p.replace(/\/+$/, "").split("/").pop() || "").toLowerCase().replace(/[^a-z0-9_() ]+/g, "_").replace(/^_+|_+$/g, "");
function driveURL(name) {
  const tailnet = (st()?.MagicDNSSuffix || st()?.CurrentTailnet?.MagicDNSSuffix || "").replace(/\.$/, "");
  const machine = selfDNS().split(".")[0];
  if (!tailnet || !machine) return "";
  return `http://100.100.100.100:8080/${tailnet}/${machine}/${encodeURIComponent(name)}/`;
}

const DRIVE_POLICY = `"nodeAttrs": [{
  "target": ["autogroup:member"],
  "attr": ["drive:share", "drive:access"]
}],
"grants": [{
  "src": ["autogroup:member"],
  "dst": ["autogroup:self"],
  "app": {
    "tailscale.com/cap/drive": [
      { "shares": ["*"], "access": "rw" }
    ]
  }
}]`;

function renderDrive(live) {
  const list = live ? driveShares() : [];
  const allowed = live && canShare();
  $("#driveTitle").innerHTML = `Shared folders <small>${list.length ? `${list.length} shared` : ""}</small>`;

  const empty = $("#driveEmpty");
  if (!live) {
    empty.hidden = false;
    empty.innerHTML = `<b>Not connected</b>Connect on the Status tab to share folders from this phone.`;
  } else if (!list.length) {
    empty.hidden = false;
    empty.innerHTML = allowed ? `<b>No folders shared</b>Share one below and it shows up on your other devices.` : `<b>No folders shared</b>`;
  } else empty.hidden = true;

  for (const k of S.dv.open) if (!list.some((x) => x.name === k)) S.dv.open.delete(k);
  reconcile($("#driveRows"), list, (x) => x.name, serveRow, updateDriveRow);

  const isDefault = (prefs()?.ControlURL || DEFAULT_CONTROL).replace(/\/+$/, "") === DEFAULT_CONTROL;
  $("#driveGate").innerHTML = live && !allowed ? `<div class="formblock dr-gate">
      <span class="t">Your tailnet doesn't let this phone share folders</span>
      <span class="d">Add the <span class="mono">drive:share</span> attribute to this device in the tailnet policy file. Devices that open the folders need <span class="mono">drive:access</span> and a grant like this one.${list.length ? " The folders listed above aren't served until then." : ""}</span>
      <pre class="out">${esc(DRIVE_POLICY)}</pre>
      <div class="acts">
        <button class="btn sm" type="button" data-copy="${esc(DRIVE_POLICY)}" data-copy-label="policy snippet">${icon("copy", "sm")}Copy snippet</button>
        ${isDefault ? `<button class="btn sm" type="button" data-act="serve-open" data-url="https://login.tailscale.com/admin/acls/file">${icon("link", "sm")}Edit policy</button>` : ""}
      </div>
    </div>` : "";

  renderDriveForm(live, allowed);
}

function updateDriveRow(el, x) {
  const open = S.dv.open.has(x.name);
  const busy = S.busy.has(`drive:${x.name}`);
  const url = driveURL(x.name);
  const rn = S.dv.rn.get(x.name) ?? x.name;
  const sig = JSON.stringify([x, open, busy, url]);
  if (el._sig === sig) return;
  el._sig = sig;
  el.innerHTML = `<button class="br-main dr-row" type="button" data-drive="${esc(x.name)}" aria-expanded="${open}">
      <span class="dr-ic">${icon("folder")}</span>
      <span class="where"><b>${esc(x.name)}</b><small class="mono">${esc(x.path)}</small></span>
    </button>
    ${open ? `<div class="br-detail">
      ${url ? `<dl class="kv dr-kv"><dt>Address</dt><dd class="mono">${esc(url)}</dd></dl>
      <p class="sv-note">Use this address on another device on your tailnet: in Files or Finder, connect to a server or map a network drive.</p>` : ""}
      <div class="form-row"><input class="input" data-rename="${esc(x.name)}" value="${esc(rn)}" aria-label="New name for ${esc(x.name)}" autocomplete="off" spellcheck="false" autocapitalize="off"${busy ? " disabled" : ""}><button class="btn" type="button" data-act="drive-rename" data-name="${esc(x.name)}"${busy ? " disabled" : ""}>Rename</button></div>
      <div class="acts">
        ${url ? `<button class="btn sm" type="button" data-copy="${esc(url)}" data-copy-label="address">${icon("copy", "sm")}Copy address</button>` : ""}
        <button class="btn sm danger" type="button" data-act="drive-rm" data-name="${esc(x.name)}"${busy ? ' aria-busy="true" disabled' : ""}>Stop sharing</button>
      </div>
    </div>` : ""}`;
}
document.addEventListener("input", (e) => {
  const n = e.target.dataset?.rename;
  if (n !== undefined) S.dv.rn.set(n, e.target.value);
  if (e.target.id?.startsWith("dv")) { S.dv.err = ""; $("#driveErr").innerHTML = ""; updateDrivePreview(); }
});

function renderDriveForm(live, allowed) {
  const form = $("#driveForm");
  form.hidden = $("#driveNew").hidden = live && !allowed;
  if (!form.childElementCount) {
    form.innerHTML = `
      <label class="fld"><span class="flab">Folder on this phone</span><input class="input mono" id="dvPath" data-field="dvpath" placeholder="/sdcard/Download" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
      <label class="fld"><span class="flab">Share name</span><input class="input" id="dvName" data-field="dvname" autocomplete="off" spellcheck="false" autocapitalize="off"></label>
      <span class="d">Lowercase letters, digits, spaces, _ and brackets. Other devices see the folder under this name and can read, add and delete files in it.</span>
      <p class="sv-preview" id="dvPreview" aria-live="polite"></p>
      <button class="btn primary go block" type="button" data-act="drive-add">Share folder</button>`;
  }
  updateDrivePreview();
  const busy = S.busy.has("drive-add");
  for (const el of form.querySelectorAll("button, input")) el.disabled = !allowed || (busy && el.tagName === "BUTTON");
  form.querySelector('[data-act="drive-add"]').toggleAttribute("aria-busy", busy);
  form.setAttribute("aria-disabled", String(!allowed));

  const err = S.dv.err;
  $("#driveErr").innerHTML = err
    ? `<div class="alert" role="alert"><span class="glyph">${icon("alert")}</span><div class="msg"><b>Couldn't share the folder</b><span>${esc(driveErrText(err))}</span></div></div>`
    : "";
}

function driveFormName() {
  const typed = driveName($("#dvName")?.value || "");
  return typed || nameFromPath(($("#dvPath")?.value || "").trim());
}

function updateDrivePreview() {
  const el = $("#dvPreview");
  if (!el) return;
  const name = driveFormName();
  $("#dvName").placeholder = nameFromPath(($("#dvPath")?.value || "").trim()) || "documents";
  const url = name && validDriveName(name) ? driveURL(name) : "";
  el.innerHTML = url ? `Opens at <span class="mono">${esc(url)}</span>` : "";
}

function driveErrText(out) {
  const all = String(out).split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
  if (/no such file or directory/.test(all)) return "That folder doesn't exist. Check the full path. For shared storage, try /data/media/0/… if /sdcard/… fails.";
  if (/not a directory/.test(all)) return "That's a file. Share the folder that contains it.";
  if (/drive:share|sharing not enabled/.test(all)) return "Your tailnet doesn't let this phone share folders. Add the drive:share attribute in the policy file.";
  if (/share not found/.test(all)) return "That share is already gone.";
  return firstLine(all.replace(/^\d{3} [A-Za-z ]+:\s*/, "")) || "tailscale drive failed";
}

async function driveAdd() {
  const path = $("#dvPath").value.trim().replace(/(.)\/+$/, "$1");
  const name = driveFormName();
  if (!path) return toast("Enter the full path of a folder");
  if (!path.startsWith("/")) return toast("Use the full path, starting with /");
  if (path === "/") return toast("Pick a folder, not the whole phone");
  if (!name || !validDriveName(name)) return toast("Share names use lowercase letters, digits, spaces, _ and brackets");
  const existing = driveShares().find((x) => x.name === name);
  if (existing && !(await confirmDialog(`Replace "${name}"?`, `"${name}" already shares ${existing.path}. Sharing this folder under the same name replaces it.`, "Replace"))) return;
  S.dv.err = "";
  const r = await act("drive-add", () => call(["drive", "share", name, path], { timeoutMs: 20000 }), { quiet: true, quietErr: true });
  if (r && r.ok === false) {
    S.dv.err = r.output || "tailscale drive failed";
    renderServe();
  } else if (r) {
    toast(`Sharing ${path} as "${name}"`);
    for (const id of ["dvPath", "dvName"]) { const i = $(`#${id}`); delete i.dataset.dirty; i.value = ""; }
    renderServe();
  }
}

async function driveRename(old) {
  const name = driveName(S.dv.rn.get(old) ?? old);
  if (name === old) return toast("Type a new name first");
  if (!validDriveName(name)) return toast("Share names use lowercase letters, digits, spaces, _ and brackets");
  if (driveShares().some((x) => x.name === name)) return toast(`"${name}" is already in use`);
  const wasOpen = S.dv.open.has(old);
  const r = await act(`drive:${old}`, () => call(["drive", "rename", old, name], { timeoutMs: 20000 }), { quiet: true, quietErr: true });
  if (r && r.ok === false) return toast(driveErrText(r.output));
  if (r) {
    S.dv.rn.delete(old);
    if (wasOpen) S.dv.open.add(name);
    toast(`Renamed to "${name}"`);
    renderServe();
  }
}

/* ----- wireless adb ----- */

async function loadAdb() {
  const r = await call(["adb", "status"], { timeoutMs: 15000 });
  S.adb.at = Date.now();
  if (r.ok) { S.adb.st = r; S.adb.err = ""; } else S.adb.err = r.output || "Couldn't read the ADB state.";
  return !!r.ok;
}

const validPort = (v) => /^\d{1,5}$/.test(v) && +v >= 1 && +v <= 65535;

async function adbSet(on, port) {
  S.adb.want = on;
  const done = (a) => a && (on ? a.enabled : !a.managed && !a.port);
  // In a dev setup that drives the page over `adb shell`, the call itself drops when adbd restarts,
  // so the outcome is read back from `adb status` (retried while adbd comes back), not the reply.
  const r = await act("adb", async () => {
    const res = await call(on ? ["adb", "on", `--port=${port}`] : ["adb", "off"], { timeoutMs: 30000 });
    for (let i = 0; i < 10; i++) {
      if ((await loadAdb()) && done(S.adb.st)) break;
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    return res;
  }, { quiet: true, quietErr: true });
  S.adb.want = null;
  if (done(S.adb.st)) toast(on ? `Wireless ADB on, port ${S.adb.st.port}` : "Wireless ADB off");
  else toast(r?.ok === false ? firstLine(r.output) : on ? "Wireless ADB didn't come up" : "Wireless ADB is still on");
  if (S.tab === "settings") renderSettings();
}

function renderAdb() {
  const a = S.adb.st;
  const busy = S.busy.has("adb");
  const port = $("#adbPort");
  const typed = port.value.trim();

  $("#adbAlert").innerHTML = a?.exposed && !busy
    ? `<div class="alert" role="alert"><span class="glyph">${icon("alert")}</span><div class="msg"><b>ADB is open on every network</b><span>Port ${a.port} answers on Wi-Fi and mobile data too. Something else turned it on, like <code class="mono">adb tcpip</code> or another module.</span><button class="btn sm" type="button" data-act="adb-restrict">Restrict to tailnet</button></div></div>`
    : S.adb.err && !a ? `<div class="alert" role="alert"><span class="glyph">${icon("alert")}</span><div class="msg"><b>Couldn't read the ADB state</b><span>${esc(firstLine(S.adb.err))}</span></div></div>` : "";

  const on = busy && S.adb.want !== null ? S.adb.want : !!a?.managed;
  let d;
  if (!a) d = S.adb.err ? "Unavailable" : "Checking…";
  else if (busy) d = S.adb.want ? "Turning on…" : "Turning off…";
  else if (a.enabled) d = a.tun ? `On, port ${a.port}. Only devices on your tailnet can connect.` : `On, port ${a.port}. Tailscale is down, so nothing can connect right now.`;
  else if (a.exposed) d = `Off here, so port ${a.port} isn't limited to your tailnet.`;
  else if (a.managed) d = `Turned on for port ${a.managed}, but adbd isn't listening there. Turn it off and on again.`;
  else if (a.usbDebugging === false) d = "USB debugging is off. Turn it on in Developer options first: wireless ADB runs on the same switch.";
  else d = "Off. adb only works over USB.";
  const canOn = !!a && a.usbDebugging !== false;
  const usable = !!a && !busy && (on || canOn);
  $("#adbSw").innerHTML = `<div class="item"${a ? "" : ' aria-disabled="true"'}>
    <div class="txt"><label class="t" for="sw-adb">ADB over Tailscale</label><span class="d">${esc(d)}</span></div>
    <button class="switch" id="sw-adb" type="button" role="switch" data-act="adb-toggle" aria-checked="${on}"${busy ? ' aria-busy="true"' : ""}${usable ? "" : " disabled"}></button>
  </div>`;

  $("#adbPortRow").hidden = !a || on;
  fill(port, String(a?.port && !a.managed ? a.port : 5555));
  port.disabled = busy || !canOn;
  port.setAttribute("aria-invalid", String(!!typed && !validPort(typed)));

  const host = selfDNS();
  const ip = self()?.TailscaleIPs?.find((x) => x.includes(".")) || self()?.TailscaleIPs?.[0];
  const cmds = a?.enabled ? [host, ip].filter(Boolean).map((h) => `adb connect ${h.includes(":") ? `[${h}]` : h}:${a.port}`) : [];
  $("#adbConn").innerHTML = cmds.length
    ? `<div class="formblock adb-conn">
        <span class="t">Connect from a computer on your tailnet</span>
        ${cmds.map((c) => `<div class="cmd"><code class="mono">${esc(c)}</code><button class="iconbtn" type="button" data-copy="${esc(c)}" data-copy-label="command" aria-label="Copy ${esc(c)}">${icon("copy")}</button></div>`).join("")}
        <span class="d">The first time a computer connects, this phone asks you to allow it.</span>
      </div>`
    : "";

  const keys = a?.keys || [];
  $("#adbKeysTitle").innerHTML = `Allowed computers <small>${keys.length || ""}</small>`;
  const empty = $("#adbKeysEmpty");
  empty.hidden = !!keys.length;
  empty.innerHTML = !a ? `<b>${S.adb.err ? "Unavailable" : "Checking…"}</b>` : `<b>No computers allowed yet</b>When a computer connects over USB or Wi-Fi, this phone asks you to allow it, and it shows up here.`;
  reconcile($("#adbKeys"), keys, (k) => k.id, () => Object.assign(document.createElement("div"), { className: "br ak-row" }), (el, k) => {
    const kb = S.busy.has(`adb-revoke:${k.id}`);
    const sig = JSON.stringify([k, kb]);
    if (el._sig === sig) return;
    el._sig = sig;
    el.setAttribute("role", "listitem");
    el.innerHTML = `<span class="ak-ic">${icon("key")}</span>
      <span class="where"><b>${esc(k.name || "Unnamed key")}</b><small class="mono">${esc(k.id)}</small></span>
      <button class="btn sm danger" type="button" data-act="adb-revoke" data-id="${esc(k.id)}" data-name="${esc(k.name || "")}"${kb ? ' aria-busy="true" disabled' : ""}>Revoke</button>`;
  });
}

/* ----- tailscaled updates ----- */

const RELEASE_API = "https://api.github.com/repos/anasfanani/tailscale-android-cli/releases/latest";

async function loadUpdate() {
  const r = await call(["update", "status"], { timeoutMs: 15000 });
  if (!r.ok) return;
  S.up.st = r;
  if (r.running && !S.up.job) { S.up.job = true; pollUpdate(); }
}

/** Compare dotted version numbers: <0, 0, >0. */
function cmpVer(a, b) {
  const x = String(a).split("."), y = String(b).split(".");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0);
    if (d) return d;
  }
  return 0;
}

async function checkUpdate() {
  if (S.up.checking) return;
  S.up.checking = true;
  S.up.result = null;
  renderSettings();
  if (!S.up.st) await loadUpdate();
  const arch = S.up.st?.arch;
  let rel;
  try {
    const res = await fetch(RELEASE_API, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
    if (res.status === 403 || res.status === 429) throw new Error("GitHub's rate limit for this network is used up. Try again in an hour.");
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const j = await res.json();
    const re = new RegExp(`^tailscale_([0-9][0-9.]*)_${arch}\\.tgz$`);
    const asset = (j.assets || []).find((x) => re.test(x.name));
    if (!asset) throw new Error(`The latest release (${j.tag_name || "?"}) has no build for this phone's CPU.`);
    const sha = String(asset.digest || "").replace(/^sha256:/, "");
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("GitHub didn't list a checksum for that build, so it can't be verified.");
    rel = { ver: asset.name.match(re)[1], url: asset.browser_download_url, sha, page: j.html_url, at: Date.now() };
  } catch (e) {
    rel = { err: e instanceof TypeError ? "Couldn't reach GitHub. Check this phone's internet connection." : String(e.message || e), at: Date.now() };
  }
  S.up.rel = rel;
  S.up.checking = false;
  renderSettings();
}

async function startUpdate(args, label) {
  S.up.result = null;
  const r = await act("update", () => call(["update", ...args], { timeoutMs: 20000 }), { quiet: true, quietErr: true });
  if (r?.ok === false) {
    S.up.result = { rc: 1, line: firstLine(r.output), label };
    return renderSettings();
  }
  S.up.label = label;
  S.up.job = true;
  await loadUpdate();
  pollUpdate();
}

async function pollUpdate() {
  while (S.up.job) {
    if (S.tab === "settings") renderSettings();
    await new Promise((res) => setTimeout(res, 1500));
    const r = await call(["update", "status"], { timeoutMs: 15000 });
    if (!r.ok) continue; // the shell can hiccup while tailscaled restarts
    S.up.st = r;
    if (r.running) continue;
    S.up.job = false;
    const line = firstLine(r.log || "");
    S.up.result = { rc: r.rc, line, label: S.up.label };
    if (r.rc === 0) {
      toast(line || "tailscaled updated");
      S.up.result = null;
    }
  }
  await refresh();
}

function updateItems(run) {
  const u = S.up.st;
  const cur = u?.current || S.data?.binary?.version || "";
  const rel = S.up.rel;
  const job = S.up.job || u?.running;
  const lastLine = firstLine(u?.log || "");
  const btn = (act, label, cls = "", extra = "") => `<button class="btn sm${cls}" type="button" data-act="${act}"${extra}>${label}</button>`;
  let d, b = "";
  if (!u) d = "Checking…";
  else if (!u.arch) d = "There's no tailscaled build for this phone's CPU.";
  else if (job) { d = lastLine || "Updating…"; b = btn("noop", "Updating", "", ' aria-busy="true" disabled'); }
  else if (S.up.checking) { d = "Asking GitHub for the latest release…"; b = btn("update-check", "Check", "", ' aria-busy="true" disabled'); }
  else if (!rel) { d = `New builds come from ${u.repo} on GitHub.`; b = btn("update-check", "Check"); }
  else if (rel.err) { d = rel.err; b = btn("update-check", "Try again"); }
  else if (cur && cmpVer(rel.ver, cur) > 0) { d = `tailscaled ${rel.ver} is out. You have ${cur}.`; b = btn("update-apply", `Update to ${esc(rel.ver)}`, " primary go"); }
  else { d = `Up to date. ${rel.ver} is the latest release.`; b = btn("update-check", "Check again"); }
  const busy = S.busy.has("update") || S.busy.has("daemon");
  if (busy && !job) b = b.replace(/<button /, "<button disabled ");
  let out = `<div class="item upd"><div class="txt"><span class="t">Updates</span><span class="d" aria-live="polite">${esc(d)}</span></div>${b}</div>`;
  if (u?.previous && cur && u.previous !== cur && !job)
    out += `<div class="item upd"><div class="txt"><span class="t">Previous version</span><span class="d">${esc(u.previous)} is kept in case the new one misbehaves.</span></div>${btn("update-rollback", `Go back to ${esc(u.previous)}`, "", busy ? " disabled" : "")}</div>`;
  return out;
}

function renderUpdMsg() {
  const r = S.up.result;
  if (!r || S.up.job) return ($("#updMsg").innerHTML = "");
  const t = r.rc === 2 ? (r.label === "rollback" ? "Going back didn't work" : "Update rolled back")
    : r.rc === 3 ? "The update failed and the old tailscaled couldn't be put back"
    : r.label === "rollback" ? "Couldn't go back to the previous version" : "The update didn't go through";
  const more = r.rc === 3 ? `<div class="act"><button class="btn sm" type="button" data-act="logs">Logs</button></div>` : "";
  $("#updMsg").innerHTML = `<div class="alert upd-alert" role="alert"><span class="glyph">${icon("alert")}</span><div class="msg"><b>${esc(t)}</b><span>${esc(r.line || "No details.")}${r.rc === 1 && !/nothing (was )?changed/i.test(r.line || "") ? " Nothing was changed." : ""}</span></div>${more}</div>`;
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
  const upJob = S.up.job || !!S.up.st?.running;
  const dBusy = S.busy.has("daemon") || upJob;
  $("#daemon").innerHTML = `${switchItem("autostart", p, mode)}
    <div class="item"><div class="txt"><span class="t">tailscaled ${esc(bin?.version || "")}</span><span class="d">${upJob ? "Being replaced. It restarts on its own." : run ? `Running${S.data?.daemon?.pid ? ` as PID ${S.data.daemon.pid}` : ""}${S.data?.daemon?.startedAt ? `, up ${F.span(Date.now() / 1000 - S.data.daemon.startedAt)}` : ""}` : "Stopped"}</span></div></div>
    <div class="item"><div class="txt" style="display:flex;gap:8px">
      ${run || upJob ? `<button class="btn sm" type="button" data-act="daemon:restart"${dBusy ? " disabled" : ""}>Restart</button><button class="btn sm danger" type="button" data-act="daemon:stop"${dBusy ? " disabled" : ""}>Stop</button>`
        : `<button class="btn sm primary go" type="button" data-act="daemon:start"${dBusy ? ' aria-busy="true" disabled' : ""}>Start</button>`}
    </div></div>
    ${updateItems(run)}`;
  renderUpdMsg();
  renderAdb();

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
  if (!["status", "peers", "exit", "serve", "settings", "logs"].includes(tab)) tab = "status";
  S.tab = tab;
  for (const v of document.querySelectorAll(".view")) v.classList.toggle("on", v.id === `v-${tab}`);
  $("#topbar").hidden = tab === "logs";
  if (push && location.hash.slice(1) !== tab) history.pushState(null, "", `#${tab}`);
  window.scrollTo(0, 0);
  render();
  if (tab === "logs") loadLog();
  if (tab === "serve") loadServe().then(renderServe);
  if (tab === "settings") Promise.all([loadAdb(), loadUpdate()]).then(() => { if (S.tab === "settings") renderSettings(); });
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
  if (d.serve) {
    S.sv.open.has(d.serve) ? S.sv.open.delete(d.serve) : S.sv.open.add(d.serve);
    return renderServe();
  }
  if (d.drive) {
    S.dv.open.has(d.drive) ? S.dv.open.delete(d.drive) : S.dv.open.add(d.drive);
    return renderServe();
  }
  if (d.svproto) {
    S.sv.proto = d.svproto;
    S.sv.err = "";
    return renderServe();
  }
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
    case "serve-add": return serveAdd();
    case "serve-rm": {
      const e = serveEntries(S.serve.cfg).find((x) => x.key === d.key);
      if (!e) return;
      const args = ["serve", "remove", `--proto=${e.proto}`, `--port=${e.port}`];
      if (e.path && e.path !== "/") args.push(`--path=${e.path}`);
      return act(`serve-rm:${e.key}`, () => call(args, { timeoutMs: 30000 }), { ok: `Stopped serving ${e.url}` });
    }
    case "serve-reset":
      if (await confirmDialog("Stop serving everything?", "Every address on this list stops answering. The services on this phone keep running.", "Stop all"))
        return act("serve-reset", () => call(["serve", "reset"], { timeoutMs: 30000 }), { ok: "Stopped serving everything" });
      return;
    case "serve-open": return openUrl(d.url);
    case "drive-add": return driveAdd();
    case "drive-rename": return driveRename(d.name);
    case "adb-toggle": {
      const on = t.getAttribute("aria-checked") !== "true";
      if (!on) return adbSet(false);
      const port = $("#adbPort").value.trim() || "5555";
      if (!validPort(port)) return toast("Use a port from 1 to 65535");
      delete $("#adbPort").dataset.dirty;
      return adbSet(true, port);
    }
    case "adb-restrict": return adbSet(true, S.adb.st?.port || 5555);
    case "adb-revoke": {
      const who = d.name || "this computer";
      if (!(await confirmDialog(`Revoke ${who}?`, "It has to be allowed on this phone again before it can use adb. Open adb sessions on every computer drop and reconnect.", "Revoke"))) return;
      let gone = false;
      const r = await act(`adb-revoke:${d.id}`, async () => {
        const res = await call(["adb", "revoke", `--id=${d.id}`], { timeoutMs: 20000 });
        for (let i = 0; i < 8 && !gone; i++) {
          if (await loadAdb()) gone = !S.adb.st.keys.some((k) => k.id === d.id);
          if (!gone) await new Promise((ok) => setTimeout(ok, 1000));
        }
        return res;
      }, { quiet: true, quietErr: true });
      toast(gone ? `Revoked ${who}` : r?.ok === false ? firstLine(r.output) : "That key is still allowed");
      return renderSettings();
    }
    case "update-check": return checkUpdate();
    case "update-apply": {
      const rel = S.up.rel;
      if (!rel?.url) return;
      const cur = S.up.st?.current || "";
      if (!(await confirmDialog(`Update tailscaled to ${rel.ver}?`, `Downloads the build from ${S.up.st?.repo || "GitHub"}, checks its SHA-256 against GitHub's, and restarts tailscaled. Anything connected over Tailscale, like SSH or ADB, drops for a few seconds.${cur ? ` ${cur} is kept so you can go back.` : ""}`, "Update"))) return;
      return startUpdate(["apply", `--url=${rel.url}`, `--sha256=${rel.sha}`], "apply");
    }
    case "update-rollback": {
      const prev = S.up.st?.previous;
      if (!prev || !(await confirmDialog(`Go back to tailscaled ${prev}?`, "tailscaled restarts on the previous version. Anything connected over Tailscale drops for a few seconds. The current version is kept, so you can switch again.", "Go back"))) return;
      return startUpdate(["rollback"], "rollback");
    }
    case "drive-rm":
      return act(`drive:${d.name}`, () => call(["drive", "unshare", d.name], { timeoutMs: 20000 }), { ok: `Stopped sharing "${d.name}"` });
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
