#!/usr/bin/env node
// Self-test: starts server.mjs on a random port against a temp webroot and checks it against the emulator (harmless cmds only).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ksu-selftest-'));
const root = path.join(tmp, 'root'); fs.mkdirSync(root);
fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><html><head><title>t</title></head><body>hi</body></html>');
fs.writeFileSync(path.join(tmp, 'module.prop'), 'secret');

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`); };

const srv = spawn('node', [path.join(here, 'server.mjs'), '--port', '0', '--root', root], { stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
const base = await new Promise((res, rej) => {
  const t = setInterval(() => { const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(log); if (m) { clearInterval(t); res(m[1]); } }, 50);
  setTimeout(() => rej(new Error('server did not start: ' + log)), 10000);
});
const exec = async (cmd, options = {}) => (await fetch(base + '/__dev/exec', { method: 'POST', body: JSON.stringify({ cmd, options }) })).json();

// (a) byte-exact round-trips. Expected stdout computed independently of the shell where possible via printf %s of a base64 payload.
const nasty = [
  ['printf with %', `printf '%s|%d|%%\\n' abc 42`, 'abc|42|%\n'],
  ["single quotes", `echo 'it'"'"'s'`, "it's\n"],
  ['double quotes', `echo "say \\"hi\\""`, 'say "hi"\n'],
  ['$HOME literal in single quotes', `echo '$HOME $(id) \`x\`'`, '$HOME $(id) `x`\n'],
  ['backslashes', `printf '%s\\n' 'a\\b\\\\c\\n'`, 'a\\b\\\\c\\n\n'],
  ['multi-line heredoc', `cat <<'EOT'\nline1 $X\n  "q" 'r'\n\\tab\nEOT`, 'line1 $X\n  "q" \'r\'\n\\tab\n'],
  ['unicode', `echo '✔ ü 中'`, '✔ ü 中\n'],
  ['pipes and &&', `echo abc | tr a-z A-Z && echo done`, 'ABC\ndone\n'],
  ['newlines inside quotes', `echo 'a\nb'`, 'a\nb\n'],
  ['unicode in command via printf octal-free', `printf '%s' '✔ ü 中'`, '✔ ü 中'],
];
for (const [n, cmd, want] of nasty) {
  const r = await exec(cmd);
  check('(a) ' + n, r.errno === 0 && r.stdout === want, JSON.stringify(r) + ' want ' + JSON.stringify(want));
}
{ const r = await exec(`head -c 204800 /dev/zero | tr '\\0' 'x'`);
  check('(a) 200 KB stdout', r.errno === 0 && r.stdout.length === 204800 && /^x+$/.test(r.stdout), `errno=${r.errno} len=${r.stdout?.length}`); }
{ const big = 'y'.repeat(50000); const r = await exec(`echo ${big} | wc -c`);
  check('(a) 50 KB command string', r.errno === 0 && r.stdout.trim() === '50001', JSON.stringify(r).slice(0, 200)); }

// (b)
{ const r = await exec(`sh -c 'echo out; echo err >&2; exit 3'`);
  check('(b) errno=3, stdout/stderr separate', r.errno === 3 && r.stdout === 'out\n' && r.stderr === 'err\n', JSON.stringify(r)); }
// (c)
{ const r = await exec('pwd; echo "$FOO|$BAR"', { cwd: '/data/adb', env: { FOO: "a'b $x", BAR: 'z"\\' } });
  check('(c) cwd + env options', r.errno === 0 && r.stdout === `/data/adb\na'b $x|z"\\\n`, JSON.stringify(r)); }
{ const r = await exec('pwd', { cwd: '/nonexistent-dir-xyz' });
  check('(c) bad cwd -> nonzero', r.errno !== 0, JSON.stringify(r)); }
// (d)
{ const t0 = Date.now(); const r = await exec('sleep 20', { timeout: 1000 });
  check('(d) timeout -> errno 124', r.errno === 124 && Date.now() - t0 < 5000, JSON.stringify(r) + ' ms=' + (Date.now() - t0)); }
// spawn streaming
{ const r = await fetch(base + '/__dev/spawn', { method: 'POST', body: JSON.stringify({ cmd: 'sh', args: ['-c', 'echo one; sleep 1; echo two >&2; exit 5'], options: {} }) });
  const txt = await r.text(); const ev = txt.trim().split('\n').map(l => JSON.parse(l));
  check('(extra) spawn streams stdout/stderr/exit', ev.some(e => e.t === 'stdout' && e.d === 'one\n') && ev.some(e => e.t === 'stderr' && e.d === 'two\n') && ev.at(-1).t === 'exit' && ev.at(-1).code === 5, txt); }
// (e) traversal
for (const p of ['/../module.prop', '/%2e%2e/module.prop', '/..%2fmodule.prop', '/a/../../module.prop']) {
  // raw socket request so the client doesn't normalise the path
  const r = await new Promise(res => { const net = import('node:net').then(({ default: net }) => { const u = new URL(base); const s = net.connect(u.port, u.hostname, () => s.write(`GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)); let d = ''; s.on('data', c => d += c); s.on('close', () => res(d)); }); });
  check(`(e) traversal refused: ${p}`, !r.includes('secret') && /^HTTP\/1.1 (403|404|400)/.test(r), r.slice(0, 80));
}
// (f)
{ const t = await (await fetch(base + '/')).text(); const h = await fetch(base + '/');
  check('(f) shim injected first in <head>', /<head>\s*<script src="\/__dev\/ksu-shim\.js"><\/script><title>/.test(t), t);
  check('(f) no-cache header', /no-store/.test(h.headers.get('cache-control') || '')); 
  const c = await (await fetch(base + '/internal/colors.css')).text();
  check('(f) colors.css has --surfaceContainerHighest + dark media', c.includes('--surfaceContainerHighest') && c.includes('prefers-color-scheme: dark'));
  const i = await (await fetch(base + '/internal/insets.css', { headers: { cookie: 'dev_insetTop=50' } })).text();
  check('(f) insets.css honours cookie', i.includes('--window-inset-top:50px') && i.includes('--window-inset-bottom:24px')); }
// (g) serial guard with a recording fake adb: must never be invoked.
{ const rec = path.join(tmp, 'adb-calls.log'); const fake = path.join(tmp, 'fake-adb');
  fs.writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${rec}'\nexit 1\n`, { mode: 0o755 });
  const r = spawnSync('node', [path.join(here, 'server.mjs'), '--port', '0', '--serial', '192.168.7.128:5555', '--root', root], { env: { ...process.env, DEV_ADB: fake, DEV_ALLOW_DEVICE: '' }, encoding: 'utf8', timeout: 10000 });
  const calls = fs.existsSync(rec) ? fs.readFileSync(rec, 'utf8') : '';
  check('(g) non-emulator serial refused: exit non-zero + message', r.status !== 0 && r.status !== null && /not an emulator/.test(r.stderr), `status=${r.status} ${r.stderr}`);
  check('(g) adb never invoked (recording fake adb log empty)', calls === '' && !/\[adb\]/.test(r.stdout + r.stderr), JSON.stringify(calls));
  console.log('      guard stderr: ' + r.stderr.trim()); }

srv.kill(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
