// Formatting helpers. No DOM here.

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Tailscale DERP region codes are airport-style already; name the common ones.
const DERP = {
  nyc: "New York", sfo: "San Francisco", sin: "Singapore", fra: "Frankfurt", syd: "Sydney", blr: "Bangalore",
  tok: "Tokyo", lhr: "London", sao: "São Paulo", ord: "Chicago", dfw: "Dallas", sea: "Seattle", den: "Denver",
  mia: "Miami", hkg: "Hong Kong", nai: "Nairobi", jnb: "Johannesburg", par: "Paris", mad: "Madrid", ams: "Amsterdam",
  waw: "Warsaw", tor: "Toronto", hnl: "Honolulu", lax: "Los Angeles", dbi: "Dubai", iad: "Ashburn", hel: "Helsinki",
  sto: "Stockholm", mel: "Melbourne", bom: "Mumbai", sfo2: "San Francisco",
};
export const relayName = (code) => (code ? DERP[code] || code.toUpperCase() : "");

export const shortHost = (dns, fallback) => {
  if (dns) return dns.replace(/\.$/, "").split(".")[0];
  return fallback || "";
};

export const v4 = (ips) => (ips || []).find((ip) => ip.includes(".")) || "";
export const v6 = (ips) => (ips || []).find((ip) => ip.includes(":")) || "";

const ZERO = /^0001-01-01/;
export function ago(ts, now = Date.now()) {
  if (!ts || ZERO.test(ts)) return "";
  const t = typeof ts === "number" ? ts * 1000 : Date.parse(ts);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d < 60 ? `${d} days ago` : new Date(t).toLocaleDateString();
}

export function span(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "";
  if (sec < 60) return `${Math.floor(sec)}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function bytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`;
}

export const osName = (os) =>
  ({ linux: "Linux", android: "Android", windows: "Windows", macOS: "macOS", iOS: "iOS", freebsd: "FreeBSD", tvOS: "tvOS", js: "Web" })[os] || os || "";

/**
 * How a peer is reached right now.
 * kind: offline | direct | relay | idle
 */
export function link(p) {
  if (!p.Online) return { kind: "offline", label: "Offline", sub: ago(p.LastSeen) };
  if (p.CurAddr) return { kind: "direct", label: "Direct", sub: "" };
  if (p.Relay && (p.Active || p.RxBytes > 0 || p.TxBytes > 0)) return { kind: "relay", label: `Relay ${p.Relay.toUpperCase()}`, sub: relayName(p.Relay) };
  return { kind: "idle", label: "Idle", sub: relayName(p.Relay) };
}
const RANK = { direct: 0, relay: 1, idle: 2, offline: 3 };

export function peerList(status) {
  const peers = Object.values(status?.Peer || {});
  return peers
    .map((p) => ({ p, l: link(p) }))
    .sort((a, b) => {
      const r = RANK[a.l.kind] - RANK[b.l.kind];
      if (r) return r;
      if (a.l.kind === "offline") return (Date.parse(b.p.LastSeen) || 0) - (Date.parse(a.p.LastSeen) || 0);
      return shortHost(a.p.DNSName, a.p.HostName).localeCompare(shortHost(b.p.DNSName, b.p.HostName));
    });
}

/** Deterministic bar pattern from the node key, drawn as the pass's scan block. */
export function barcode(seed, width = 300, height = 44) {
  let h = 2166136261 >>> 0;
  const s = String(seed || "tailscale");
  const next = () => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    return h;
  };
  let x = 0;
  let out = "";
  out += `<rect x="0" y="0" width="3" height="${height}"/><rect x="5" y="0" width="1.5" height="${height}"/>`;
  x = 9;
  while (x < width - 10) {
    const r = next();
    const w = 1 + (r % 4) * 0.9;
    const gap = 1.2 + ((r >>> 4) % 3) * 1.1;
    if ((r >>> 8) % 7 !== 0) out += `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${height}"/>`;
    x += w + gap;
  }
  out += `<rect x="${width - 6.5}" y="0" width="1.5" height="${height}"/><rect x="${width - 3}" y="0" width="3" height="${height}"/>`;
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true" fill="currentColor">${out}</svg>`;
}
