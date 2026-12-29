## Unreleased

### New
- WebUI: Serve tab. Share a local port, address, file or folder with the tailnet over HTTP or HTTPS (optionally under a path), or forward raw TCP; list, copy and stop what's shared. Uses `tailscale serve --bg`, so it survives daemon restarts and reboots. HTTPS needs certificates from the control server (not available on Headscale); the page says so instead of failing silently.
- `webui.sh serve status|add|remove|reset` (see `docs/webui-api.md`).
- WebUI: Shared folders (Taildrive) on the Serve tab. Share a folder under a name, see the WebDAV address other devices open, rename, stop sharing. Without the `drive:share` node attribute the page shows the policy snippet to add.
- Taildrive works on Android: tailscaled starts its file server through `sudo`, which the module now provides on the daemon's PATH only (`scripts/taildrive-sudo`). It accepts nothing but that call and runs the server as root in a private mount namespace whose root holds only the shared folders, `/system`, `/apex`, `/linkerconfig`, four device nodes and the binary, so symlinks inside a share can't reach the rest of the phone. Stopping the daemon also stops a leftover file server.
- `webui.sh drive share|unshare|rename` (see `docs/webui-api.md`).
- Wireless ADB over the tailnet only (Settings → Wireless ADB). adbd's TCP mode listens on every interface, so the port is firewalled first (iptables and ip6tables chain `ts_adb`: loopback and `tailscale0` in, everything else dropped) and only then opened; turning it off closes the port before the firewall comes down. The page shows the `adb connect` commands (MagicDNS name and IP), warns when another tool left adb open on every network and offers to restrict it, and lists the computers allowed to use adb with a Revoke button. Survives reboots through the module's boot script; with the module disabled it stays off. `scripts/adb-tailnet`, `webui.sh adb status|on|off|revoke`.
- tailscaled updates from the WebUI (Settings → Daemon → Updates). The page asks GitHub for the latest `Kristovich/tailscale-android-cli` release, the shell downloads the build for this phone's CPU and installs it only if its SHA-256 matches the one GitHub lists, then restarts tailscaled. If the new binary doesn't come up within 20 s the old one goes back automatically; the previous version is kept for "Go back to". `webui.sh update status|apply|rollback`.

- tailscaled 1.106 (from 1.98.8). Builds now come from [Kristovich/tailscale-android-cli](https://github.com/Kristovich/tailscale-android-cli), a fork of anasfanani's build (which stopped at 1.98.8) with the same Android patch ported to the current Tailscale release. A daily workflow there re-applies the patch to each new stable Tailscale release, checks that it builds and publishes it, so the installer and the WebUI updater pick it up; when the patch no longer applies it opens an issue instead. Tailscale's own static Linux binaries don't work here (their routing rules use the fwmark bits Android's netd owns).
- The WebUI updater also works on x86_64 emulators (releases include an amd64 build).

### Fixes
- A tailscaled started from an adb shell (or the WebUI dev harness) no longer dies when adbd restarts: the service script moves it out of adbd's cgroup first. Uninstalling turns wireless ADB off.

## v2.1.0.0

First release of the [Kristovich/magisk-tailscaled](https://github.com/Kristovich/magisk-tailscaled) fork.

### New
- WebUI (WebUI X / KernelSU) for managing tailscaled: login (incl. custom login server / auth key), connect/disconnect, exit node, `tailscale set` switches, hostname, peers, ping, netcheck, logs, daemon control.
- `scripts/webui.sh`: the root backend used by the WebUI (JSON output, no jq dependency, validated arguments). See `docs/webui-api.md`.
- Start-on-boot switch: `/data/adb/tailscale/autostart.disabled` makes `start.sh` skip starting tailscaled at boot; kept across upgrades.
- `action.sh`: the manager's Action button opens the WebUI in WebUI X Portable / MMRL, or prints daemon status, backend state and Tailscale IPv4.

### Fixes
- `tailscaled.service`: the forced-kill path called `post_down` instead of `$post_down`; `pkill -9` was missing `-f`, so it never matched and always fell through to `killall`; `stop` reported success when the daemon survived SIGKILL; a daemon that died right after start aborted the script under `set -e` before the error was logged; `post_up`/`post_down` failed when module.prop was missing; an unknown command used `return` at top level.
- Process matching is anchored (`pgrep -f "^tailscaled …"`), so shells whose command line merely mentions the daemon command are no longer matched or killed.
- The daemon is started with `setsid` (when available), so it survives the calling shell (WebUI exec / adb) exiting.
- `start.sh`: `return` at top level replaced with `exit`; the service log was truncated *after* the boot messages were written (the version/start lines were lost); quoted paths.
- No ANSI colour codes when stdout is not a terminal.
- Works without busybox: falls back to toybox `pgrep`/`pkill`/`killall`/`awk`/`tail`, and `cat` for `less`/`fold`; the inotify watcher uses toybox `inotifyd` or is skipped with a log message. busybox from Magisk / KernelSU / APatch is still preferred when present.
- `tailscaled.service status` falls back to plain `tailscale status` when jq is missing.
- Installer: downloads are TLS-verified only (no `--no-check-certificate` fallback, since they become root binaries); if a download fails the previous install is restored before aborting. Devices whose wget cannot verify TLS should use the full zip. webroot/ permissions set on Magisk (KernelSU/APatch manage their own).
- A sign-in left pending or failed before a reboot is forgotten at boot and on logout.

### Packaging
- Module author `anasfanani, Kristovich`; update checks, release zips and changelog now point at the fork (`main` branch).
- Single `update.json` (removed `update-arm.json`, `update-arm64.json`).
- Release zip includes `webroot/` (incl. `webroot/config.json`) and `action.sh`; excludes dev/docs/design files. The build fails if the WebUI is missing.
- GitHub Actions: `actions/checkout@v7`, `softprops/action-gh-release@v3`.
- README rewritten for v2 (kernel TUN mode, current paths and commands) and the WebUI.

## v2.0.0.1

- 429e1b0 build: fix version bump and add pre-release for build version
- 75834b4 fix: path order

## v2.0.0.0

### ⚠️ Important Notice
This build may be unstable. Please test thoroughly and report any issues you encounter.

**Exit Node Warning**: Using exit nodes may cause battery drain. Not recommended for 24/7 use.

**Testing Your Connection**:
- Check IP: https://browserleaks.com/ip
- Check DNS leaks: https://browserleaks.com/dns

### Major Rewrite
This is a complete rewrite of the module with significant improvements.

### What's New
- **Better DNS handling** - Improved DNS configuration and compatibility
- **SSH support** - Enhanced SSH functionality
- **Exit node support** - Better exit node handling
- **Hotspot client support** - Works with Android hotspot clients
- **VPN compatibility** - Can now run alongside other VPN apps
- **Root & Non-root mode** - Works in both root and non-root environments

### Technical Changes
- Removed all wrapper scripts for better performance
- Now uses tailscaled binaries from [tailscale-android-cli](https://github.com/anasfanani/tailscale-android-cli)
- Simplified module structure
- Improved stability and reliability

### Breaking Changes
This is a major version update. Please backup your configuration before upgrading.
