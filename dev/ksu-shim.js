// Dev shim replicating the KernelSU / WebUI X `ksu` JS bridge. Executes via POST /__dev/exec|spawn -> adb on the emulator.
(function () {
  'use strict';
  var qs = new URLSearchParams(location.search);
  // Query params -> cookies, so the stub /internal/*.css requests (which carry no page query) can read them.
  ['insetTop', 'insetBottom', 'seed'].forEach(function (k) {
    var v = qs.get(k);
    if (v !== null) document.cookie = 'dev_' + k + '=' + encodeURIComponent(v) + '; path=/; SameSite=Lax';
  });
  // On device the host serves https://mui.kernelsu.org/internal/*.css. Rewrite such <link>s to same-origin stubs.
  var fix = function (el) {
    if (el.tagName === 'LINK' && /^https?:\/\/mui\.kernelsu\.org\/internal\//.test(el.getAttribute('href') || ''))
      el.setAttribute('href', el.getAttribute('href').replace(/^https?:\/\/mui\.kernelsu\.org/, ''));
  };
  new MutationObserver(function (ms) { ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.nodeType === 1) fix(n); }); }); })
    .observe(document, { childList: true, subtree: true });

  var modInfo = { id: 'magisk-tailscaled', name: 'Magisk Tailscaled', moduleDir: '/data/adb/modules/magisk-tailscaled' };
  try {
    var x = new XMLHttpRequest(); x.open('GET', '/__dev/moduleprop', false); x.send();
    var p = JSON.parse(x.responseText);
    if (p.version) modInfo.version = p.version;
    if (p.versionCode) modInfo.versionCode = Number(p.versionCode) || p.versionCode;
  } catch (e) {}

  function post(path, body, signal) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: signal });
  }
  function parseOpts(s) { try { return s ? JSON.parse(s) : {}; } catch (e) { return {}; } }

  var toastEl, toastTimer;
  function toast(msg) {
    console.log('[ksu.toast]', msg);
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'all:initial;position:fixed;left:50%;bottom:64px;transform:translateX(-50%);max-width:80vw;padding:10px 16px;border-radius:20px;background:#323232;color:#fff;font:14px/1.3 sans-serif;z-index:2147483647;pointer-events:none;opacity:0;transition:opacity .2s;box-sizing:border-box;text-align:center';
      (document.body || document.documentElement).appendChild(toastEl);
    }
    if (!toastEl.isConnected) (document.body || document.documentElement).appendChild(toastEl);
    toastEl.textContent = String(msg); toastEl.style.opacity = '1';
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toastEl.style.opacity = '0'; }, 2500);
  }

  window.ksu = {
    exec: function (cmd, optionsJson, callbackName) {
      post('/__dev/exec', { cmd: String(cmd), options: parseOpts(optionsJson) })
        .then(function (r) { return r.json(); })
        .then(function (j) { window[callbackName](j.errno, j.stdout, j.stderr); },
              function (e) { window[callbackName](1, '', 'dev bridge error: ' + e); });
    },
    spawn: function (cmd, argsJson, optionsJson, callbackName) {
      var cb = window[callbackName];
      var args = []; try { args = argsJson ? JSON.parse(argsJson) : []; } catch (e) {}
      post('/__dev/spawn', { cmd: String(cmd), args: args, options: parseOpts(optionsJson) }).then(function (r) {
        var reader = r.body.getReader(), dec = new TextDecoder(), buf = '';
        function line(l) {
          if (!l) return; var m = JSON.parse(l);
          if (m.t === 'stdout') cb.stdout.emit('data', m.d);
          else if (m.t === 'stderr') cb.stderr.emit('data', m.d);
          else if (m.t === 'exit') cb.emit('exit', m.code);
          else if (m.t === 'error') cb.emit('error', m.d);
        }
        (function pump() {
          return reader.read().then(function (s) {
            if (s.done) { line(buf); return; }
            buf += dec.decode(s.value, { stream: true });
            var i; while ((i = buf.indexOf('\n')) >= 0) { line(buf.slice(0, i)); buf = buf.slice(i + 1); }
            return pump();
          });
        })().catch(function (e) { cb.emit('error', String(e)); });
      }, function (e) { cb.emit('error', String(e)); });
    },
    toast: toast,
    fullScreen: function (b) { console.log('[ksu.fullScreen]', b); },
    enableEdgeToEdge: function (b) { console.log('[ksu.enableEdgeToEdge]', b); },
    moduleInfo: function () { return JSON.stringify(modInfo); }
  };
  window.webui = {
    exit: function () { console.log('[webui.exit]'); },
    canGoBack: function () { return false; },
    goBack: function () { console.log('[webui.goBack]'); },
    setRefreshing: function (b) { console.log('[webui.setRefreshing]', b); },
    confirm: function (o) { console.log('[webui.confirm]', o); return window.confirm((o && o.title ? o.title + '\n\n' : '') + (o && o.message || '')); }
  };
})();
