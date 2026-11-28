// Root bridge: wraps the host's `ksu` JavaScript interface (KernelSU WebUI,
// WebUI X, MMRL) and the module backend script described in docs/webui-api.md.

const API = "/data/adb/tailscale/scripts/webui.sh";
let seq = 0;

export const hasBridge = () => typeof window.ksu === "object" && typeof window.ksu.exec === "function";

/** Run a shell command as root. Resolves {errno, stdout, stderr}; never rejects. */
export function exec(cmd, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    if (!hasBridge()) {
      resolve({ errno: -1, stdout: "", stderr: "No root bridge: open this page from your root manager's module WebUI or WebUI X." });
      return;
    }
    const cb = `__tsui_cb_${Date.now().toString(36)}_${seq++}`;
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      delete window[cb];
      resolve(r);
    };
    const timer = setTimeout(() => finish({ errno: 124, stdout: "", stderr: "Timed out waiting for the root shell." }), timeoutMs);
    window[cb] = (errno, stdout, stderr) => finish({ errno: Number(errno), stdout: stdout ?? "", stderr: stderr ?? "" });
    try {
      window.ksu.exec(cmd, "{}", cb);
    } catch (e) {
      finish({ errno: -1, stdout: "", stderr: String(e && e.message || e) });
    }
  });
}

/** Quote one argument as a single POSIX shell word. */
export const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function api(args, opts) {
  return exec(`sh ${API} ${args.map(sq).join(" ")}`, opts);
}

/** JSON command: resolves the parsed object, or {ok:false, output} on any failure. */
export async function call(args, opts) {
  const r = await api(args, opts);
  const out = r.stdout.trim();
  if (out) {
    try {
      return JSON.parse(out);
    } catch {
      /* fall through */
    }
  }
  return { ok: false, output: (r.stderr || out || `exit ${r.errno}`).trim() };
}

/** Text command: resolves {ok, text}. */
export async function text(args, opts) {
  const r = await api(args, opts);
  return { ok: r.errno === 0, text: (r.stdout + (r.stderr ? (r.stdout ? "\n" : "") + r.stderr : "")).replace(/\s+$/, "") };
}

export function toast(msg) {
  try {
    if (hasBridge() && typeof window.ksu.toast === "function") return window.ksu.toast(msg);
  } catch {}
  window.dispatchEvent(new CustomEvent("tsui:toast", { detail: msg }));
}

export function moduleInfo() {
  try {
    if (hasBridge() && typeof window.ksu.moduleInfo === "function") return JSON.parse(window.ksu.moduleInfo());
  } catch {}
  return null;
}
