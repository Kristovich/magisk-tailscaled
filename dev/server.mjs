#!/usr/bin/env node
// Dev harness: serves webroot/ and bridges ksu.exec/ksu.spawn to an adb emulator. Node built-ins only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const ADB = process.env.DEV_ADB || 'adb';

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
const port = Number(arg('port', '8787'));
const root = path.resolve(arg('root', path.join(repo, 'webroot')));
const SERIAL_RE = /^emulator-\d+$/;
const allowAny = process.env.DEV_ALLOW_DEVICE === '1';

function die(msg) { console.error('[dev] ERROR: ' + msg); process.exit(2); }

// ---- serial guard (runs before ANY adb call when --serial is given) ----
let serial = arg('serial', null);
if (serial !== null) {
  if (!SERIAL_RE.test(serial) && !allowAny)
    die(`--serial ${serial} is not an emulator (must match ${SERIAL_RE}). Set DEV_ALLOW_DEVICE=1 to override.`);
} else {
  let out;
  try { out = execFileSync(ADB, ['devices'], { encoding: 'utf8' }); }
  catch (e) { die('cannot run `adb devices`: ' + e.message); }
  const emus = out.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(p => SERIAL_RE.test(p[0]) && p[1] === 'device').map(p => p[0]);
  if (emus.length === 0) die('no emulator found in `adb devices` (physical devices are never auto-selected). Start one or pass --serial.');
  if (emus.length > 1) die('multiple emulators: ' + emus.join(', ') + '. Pass --serial.');
  serial = emus[0];
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
const NOCACHE = { 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache', Expires: '0' };

const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
const trunc = (s, n = 120) => { s = String(s).replace(/\n/g, '\\n'); return s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s; };

// Build the on-device script (cwd/env prelude + user command), delivered base64 as ONE shell-safe argument.
function buildArgs(script) {
  // The script travels base64-encoded over adb's stdin (no argv size limit, no re-quoting); the device shell decodes and evals it.
  return ['-s', serial, 'shell', '-T', 'eval "$(base64 -d)"'];
}
function prelude(options = {}) {
  let p = '';
  if (options.env && typeof options.env === 'object')
    for (const [k, v] of Object.entries(options.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error('bad env name: ' + k);
      p += `export ${k}=${q(v)}\n`;
    }
  if (options.cwd) p += `cd ${q(options.cwd)} || exit 1\n`;
  return p;
}
function feed(child, script) { child.stdin.on('error', () => {}); child.stdin.end(Buffer.from(script, 'utf8').toString('base64')); }
function runAdb(script, timeoutMs, onOut, onErr) {
  const argv = buildArgs(script);
  console.log(`[adb] ${serial}: ${trunc(script)}`);
  const child = spawn(ADB, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
  feed(child, script);
  let timedOut = false;
  const t = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
  child.stdout.on('data', onOut);
  child.stderr.on('data', onErr);
  return new Promise(res => {
    child.on('error', e => { clearTimeout(t); res({ code: 127, err: e.message }); });
    child.on('close', code => { clearTimeout(t); res({ code: timedOut ? 124 : (code ?? 255), timedOut }); });
  });
}
async function readBody(req) { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c).toString('utf8'); }
function json(res, code, obj) { res.writeHead(code, { ...NOCACHE, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

// ---- colors / insets stubs ----
const LIGHT = { primary:'#6750A4',onPrimary:'#FFFFFF',primaryContainer:'#EADDFF',onPrimaryContainer:'#21005D',secondary:'#625B71',onSecondary:'#FFFFFF',secondaryContainer:'#E8DEF8',onSecondaryContainer:'#1D192B',tertiary:'#7D5260',onTertiary:'#FFFFFF',tertiaryContainer:'#FFD8E4',onTertiaryContainer:'#31111D',error:'#B3261E',onError:'#FFFFFF',errorContainer:'#F9DEDC',onErrorContainer:'#410E0B',background:'#FEF7FF',onBackground:'#1D1B20',surface:'#FEF7FF',onSurface:'#1D1B20',surfaceVariant:'#E7E0EC',onSurfaceVariant:'#49454F',surfaceContainerLowest:'#FFFFFF',surfaceContainerLow:'#F7F2FA',surfaceContainer:'#F3EDF7',surfaceContainerHigh:'#ECE6F0',surfaceContainerHighest:'#E6E0E9',surfaceBright:'#FEF7FF',surfaceDim:'#DED8E1',outline:'#79747E',outlineVariant:'#CAC4D0',shadow:'#000000',scrim:'#000000',inverseSurface:'#322F35',inverseOnSurface:'#F5EFF7',inversePrimary:'#D0BCFF' };
const DARK = { primary:'#D0BCFF',onPrimary:'#381E72',primaryContainer:'#4F378B',onPrimaryContainer:'#EADDFF',secondary:'#CCC2DC',onSecondary:'#332D41',secondaryContainer:'#4A4458',onSecondaryContainer:'#E8DEF8',tertiary:'#EFB8C8',onTertiary:'#492532',tertiaryContainer:'#633B48',onTertiaryContainer:'#FFD8E4',error:'#F2B8B5',onError:'#601410',errorContainer:'#8C1D18',onErrorContainer:'#F9DEDC',background:'#141218',onBackground:'#E6E0E9',surface:'#141218',onSurface:'#E6E0E9',surfaceVariant:'#49454F',onSurfaceVariant:'#CAC4D0',surfaceContainerLowest:'#0F0D13',surfaceContainerLow:'#1D1B20',surfaceContainer:'#211F26',surfaceContainerHigh:'#2B2930',surfaceContainerHighest:'#36343B',surfaceBright:'#3B383E',surfaceDim:'#141218',outline:'#938F99',outlineVariant:'#49454F',shadow:'#000000',scrim:'#000000',inverseSurface:'#E6E0E9',inverseOnSurface:'#322F35',inversePrimary:'#6750A4' };
const block = o => Object.entries(o).map(([k, v]) => `  --${k}: ${v};`).join('\n');
const hsl = (h, s, l) => `hsl(${Math.round(h)} ${s}% ${l}%)`;
// Seed derivation: take the hue of the seed colour; primary/secondary/tertiary families are fixed-lightness HSL tones
// at that hue (secondary: same hue, low saturation; tertiary: hue+60deg). Not real HCT/Monet, just a plausible shifted palette.
function seedOverrides(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return null;
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360; const t = (h + 60) % 360;
  return {
    light: { primary: hsl(h,45,40), onPrimary:'#FFFFFF', primaryContainer: hsl(h,80,90), onPrimaryContainer: hsl(h,70,10),
      secondary: hsl(h,15,40), onSecondary:'#FFFFFF', secondaryContainer: hsl(h,30,90), onSecondaryContainer: hsl(h,30,10),
      tertiary: hsl(t,25,40), onTertiary:'#FFFFFF', tertiaryContainer: hsl(t,60,90), onTertiaryContainer: hsl(t,50,10), inversePrimary: hsl(h,90,80) },
    dark: { primary: hsl(h,90,80), onPrimary: hsl(h,70,20), primaryContainer: hsl(h,45,30), onPrimaryContainer: hsl(h,80,90),
      secondary: hsl(h,25,80), onSecondary: hsl(h,25,20), secondaryContainer: hsl(h,15,30), onSecondaryContainer: hsl(h,30,90),
      tertiary: hsl(t,50,80), onTertiary: hsl(t,40,20), tertiaryContainer: hsl(t,25,30), onTertiaryContainer: hsl(t,60,90), inversePrimary: hsl(h,45,40) } };
}
function cookies(req) { const o = {}; for (const p of (req.headers.cookie || '').split(/;\s*/)) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)); } return o; }
function colorsCss(req, url) {
  const seed = url.searchParams.get('seed') || cookies(req).dev_seed; const o = seedOverrides(seed);
  const L = { ...LIGHT, ...(o && o.light) }, D = { ...DARK, ...(o && o.dark) };
  return `/* dev stub of https://mui.kernelsu.org/internal/colors.css${o ? ' (seed ' + seed + ')' : ''} */\n:root {\n${block(L)}\n}\n@media (prefers-color-scheme: dark) {\n:root {\n${block(D)}\n}\n}\n`;
}
function insetsCss(req, url) {
  const c = cookies(req); const num = (v, d) => (v !== undefined && /^\d+(\.\d+)?$/.test(v) ? v : d);
  const T = num(url.searchParams.get('insetTop') ?? c.dev_insetTop, '32'), B = num(url.searchParams.get('insetBottom') ?? c.dev_insetBottom, '24');
  return `:root{--window-inset-top:${T}px;--window-inset-bottom:${B}px;--window-inset-left:0px;--window-inset-right:0px}\n`;
}

function sendFile(req, res, urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { res.writeHead(400, NOCACHE); return res.end('bad request'); }
  if (rel.includes('\0')) { res.writeHead(400, NOCACHE); return res.end('bad request'); }
  let file = path.resolve(root, '.' + path.posix.normalize('/' + rel).replace(/^\/+/, '/'));
  // raw check too: reject if the *unnormalised* path has a .. segment
  if (rel.split(/[\\/]/).includes('..') || (file !== root && !file.startsWith(root + path.sep))) { res.writeHead(403, NOCACHE); return res.end('forbidden'); }
  let st; try { st = fs.statSync(file); if (st.isDirectory()) { file = path.join(file, 'index.html'); st = fs.statSync(file); } }
  catch { res.writeHead(404, NOCACHE); return res.end('not found'); }
  let real; try { real = fs.realpathSync(file); } catch { res.writeHead(404, NOCACHE); return res.end('not found'); }
  const realRoot = fs.realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) { res.writeHead(403, NOCACHE); return res.end('forbidden'); }
  const ext = path.extname(file).toLowerCase();
  const headers = { ...NOCACHE, 'Content-Type': MIME[ext] || 'application/octet-stream' };
  if (ext === '.html' || ext === '.htm') {
    let html = fs.readFileSync(file, 'utf8');
    const tag = '<script src="/__dev/ksu-shim.js"></script>';
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, m => m + tag);
    else html = tag + html;
    res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : html);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

function moduleProp() {
  const o = {}; try { for (const l of fs.readFileSync(path.join(repo, 'module.prop'), 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) o[l.slice(0, i)] = l.slice(i + 1).trim(); } } catch {}
  return o;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    if (p === '/__dev/ksu-shim.js') { res.writeHead(200, { ...NOCACHE, 'Content-Type': 'text/javascript; charset=utf-8' }); return res.end(fs.readFileSync(path.join(here, 'ksu-shim.js'))); }
    if (p === '/__dev/moduleprop') return json(res, 200, moduleProp());
    if (p === '/__dev/info') return json(res, 200, { serial, root });
    if (p === '/internal/insets.css') { res.writeHead(200, { ...NOCACHE, 'Content-Type': 'text/css; charset=utf-8' }); return res.end(insetsCss(req, url)); }
    if (p === '/internal/colors.css') { res.writeHead(200, { ...NOCACHE, 'Content-Type': 'text/css; charset=utf-8' }); return res.end(colorsCss(req, url)); }
    if (p === '/__dev/exec' && req.method === 'POST') {
      let b; try { b = JSON.parse(await readBody(req)); if (typeof b.cmd !== 'string') throw new Error('cmd must be a string'); }
      catch (e) { return json(res, 400, { errno: 1, stdout: '', stderr: 'bad request: ' + e.message }); }
      let pre; try { pre = prelude(b.options || {}); } catch (e) { return json(res, 400, { errno: 1, stdout: '', stderr: e.message }); }
      const out = [], err = [];
      const timeout = Number(b.options?.timeout ?? b.timeout ?? 30000);
      const r = await runAdb(pre + b.cmd, timeout, c => out.push(c), c => err.push(c));
      let stderr = Buffer.concat(err).toString('utf8');
      if (r.err) stderr += r.err;
      if (r.timedOut) stderr += `\n[dev] timed out after ${timeout}ms\n`;
      return json(res, 200, { errno: r.code, stdout: Buffer.concat(out).toString('utf8'), stderr });
    }
    if (p === '/__dev/spawn' && req.method === 'POST') {
      // Streams NDJSON: {"t":"stdout"|"stderr","d":"..."} ... {"t":"exit","code":N}
      let b; try { b = JSON.parse(await readBody(req)); if (typeof b.cmd !== 'string') throw new Error('cmd must be a string'); }
      catch (e) { return json(res, 400, { error: e.message }); }
      const args = Array.isArray(b.args) ? b.args : [];
      let pre; try { pre = prelude(b.options || {}); } catch (e) { return json(res, 400, { error: e.message }); }
      const full = pre + [b.cmd, ...args.map(q)].join(' ');
      res.writeHead(200, { ...NOCACHE, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
      const mk = (t) => { const dec = new TextDecoder(); return c => res.write(JSON.stringify({ t, d: dec.decode(c, { stream: true }) }) + '\n'); };
      const timeout = Number(b.options?.timeout ?? 0) || 24 * 3600 * 1000;
      const argv = buildArgs(full);
      console.log(`[adb] ${serial} (spawn): ${trunc(full)}`);
      const child = spawn(ADB, argv, { stdio: ['pipe', 'pipe', 'pipe'] });
      feed(child, full);
      const t = setTimeout(() => child.kill('SIGKILL'), timeout);
      child.stdout.on('data', mk('stdout')); child.stderr.on('data', mk('stderr'));
      res.on('close', () => { if (child.exitCode === null) child.kill('SIGKILL'); });
      child.on('error', e => { clearTimeout(t); res.write(JSON.stringify({ t: 'error', d: e.message }) + '\n'); res.end(); });
      child.on('close', code => { clearTimeout(t); res.write(JSON.stringify({ t: 'exit', code: code ?? 255 }) + '\n'); res.end(); });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, NOCACHE); return res.end('method not allowed'); }
    return sendFile(req, res, p);
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500, NOCACHE); res.end('internal error'); }
});
server.listen(port, '127.0.0.1', () => {
  console.log(`[dev] listening on http://127.0.0.1:${server.address().port}/`);
  console.log(`[dev] root=${root}\n[dev] serial=${serial}`);
});
