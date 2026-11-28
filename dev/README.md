# WebUI dev harness

Runs the module's `webroot/` in a desktop browser with the KernelSU/WebUI X `ksu` bridge shimmed; `ksu.exec`/`ksu.spawn` run as root on an **Android emulator** over adb. Node built-ins only, no install step.

## Run
    node dev/server.mjs                      # auto-picks the only emulator-NNNN in `adb devices`, port 8787
    node dev/server.mjs --port 9000 --serial emulator-5556 [--root some/dir]
Open <http://127.0.0.1:8787/>. Every adb command is logged (`[adb] ...`) to the terminal.

## Query params (page URL)
- `?insetTop=40&insetBottom=24` – values for `--window-inset-*` (defaults 32 / 24). The shim copies them into cookies (`dev_insetTop`…), which the `/internal/insets.css` stub reads, since CSS requests don't carry the page query.
- `?seed=00aa44` (or `%2300aa44`) – overrides primary/secondary/tertiary families and `--inversePrimary` in `/internal/colors.css`. Derivation: hue taken from the seed; primary = HSL(h, 45%, 40%) light / (h, 90%, 80%) dark with matching on-/container tones; secondary = same hue, low saturation; tertiary = hue+60°. A simple approximation, not real Monet/HCT. Other roles stay at the M3 baseline.
- Dark scheme: emulate `prefers-color-scheme: dark` in the browser.
- `<link href="https://mui.kernelsu.org/internal/*.css">` is rewritten by the shim to the same-origin stub.

## Endpoints
`POST /__dev/exec {cmd, options:{cwd,env,timeout}}` → `{errno,stdout,stderr}` (timeout → errno 124, default 30000 ms).
`POST /__dev/spawn {cmd,args,options}` → NDJSON stream of `{t:"stdout"|"stderr",d}` and a final `{t:"exit",code}`.
Commands are base64'd and sent over adb's stdin, decoded and `eval`ed by the device shell, so quoting is byte-exact. Because stdin is used for the script, the command's own stdin is at EOF.

## Selftest
    node dev/selftest.mjs     # needs the emulator; runs only echo/printf/cat/sleep/head style commands

## Phone-size screenshot
    node dev/server.mjs &
    npx playwright screenshot --viewport-size=412,915 'http://127.0.0.1:8787/?insetTop=40' shot.png
    # dark: add --color-scheme=dark

## Safety
- Binds 127.0.0.1 only. The page can run **root** commands on the target, so don't open untrusted pages against it.
- Only `^emulator-\d+$` serials accepted; with no `--serial` a physical device is never auto-selected. `DEV_ALLOW_DEVICE=1` overrides (don't). The guard runs before any adb call.
- `DEV_ADB=/path/to/adb` selects the adb binary (used by selftest to prove the guard).
