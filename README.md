[![GitHub release](https://img.shields.io/github/release/Kristovich/magisk-tailscaled?include_prereleases=&sort=semver&color=blue)](https://github.com/Kristovich/magisk-tailscaled/releases/)
[![issues](https://img.shields.io/github/issues/Kristovich/magisk-tailscaled)](https://github.com/Kristovich/magisk-tailscaled/issues)
[![upstream](https://img.shields.io/static/v1?label=upstream&message=anasfanani/Magisk-Tailscaled&color=blue&logo=github)](https://github.com/anasfanani/Magisk-Tailscaled)

# Magisk Tailscaled

A Magisk / KernelSU / APatch module that runs [Tailscale](https://tailscale.com)'s `tailscaled`
daemon as root on Android, with a WebUI to manage it.

This is a fork of [anasfanani/Magisk-Tailscaled](https://github.com/anasfanani/Magisk-Tailscaled)
by Anas Fanani. The fork adds the WebUI, a start-on-boot switch, an Action button and
fixes to the service scripts. All credit for the original module goes to its author.

## Why not the Play Store app?

The [Tailscale app](https://play.google.com/store/apps/details?id=com.tailscale.ipn) uses
Android's VPN slot, so it cannot run next to another VPN. This module runs `tailscaled` directly
as root with its own `tailscale0` TUN interface, so Tailscale and an Android VPN can run at the
same time. It also works for hotspot clients, and gives you the full `tailscale` CLI (exit
nodes, subnet routes, Tailscale SSH, Headscale / custom control servers).

## Requirements

- A rooted device with Magisk, KernelSU (≥ 10670) or APatch.
- `arm` or `arm64` (the installer downloads or unpacks binaries for these two).
- Kernel TUN support (`/dev/net/tun`), present on practically every Android kernel.

## Install

1. Download the latest zip from [Releases](https://github.com/Kristovich/magisk-tailscaled/releases/latest):
   - `Magisk-Tailscaled-<version>.zip`: lightweight; downloads `tailscaled` and `jq` from GitHub
     during install (needs internet).
   - `Magisk-Tailscaled-<version>-full.zip`: includes the binaries.
2. Install it from the Magisk / KernelSU / APatch manager.
3. During install you can choose (volume keys, default *Yes*) to move the boot script to
   `/data/adb/service.d/`. With it there, disabling the module stops `tailscaled` and
   enabling it starts `tailscaled` again, without a reboot.
4. Reboot (or use `/dev/tailscale` and `/dev/tailscaled.service` right away; the installer
   links them for the current boot).
5. Log in: open the WebUI, or run `su -c tailscale login` and open the printed URL.

Upgrades keep `tailscaled.state`, `ssh/`, `certs/` and `autostart.disabled`. Everything else in
`/data/adb/tailscale` is moved to `/data/adb/tailscale/backups/<old versionCode>/`.

## WebUI

The module ships a WebUI (`webroot/`) for daily use: login (Tailscale or a custom login server
such as Headscale, interactive or with an auth key), connect/disconnect, exit node, the common
`tailscale set` switches (accept DNS, accept routes, shields up, SSH, advertise exit node,
…), hostname, peers, ping, netcheck, logs, Tailscale Serve (share a local port, folder or
TCP service with the tailnet), Taildrive shared folders, wireless ADB reachable only over the
tailnet, tailscaled updates without reinstalling the module, starting/stopping the daemon and
start on boot.

Taildrive needs the `drive:share` node attribute in the tailnet policy (the page shows a
snippet). tailscaled won't run its file server as root and Android has no other user to switch
to, so the module runs it as root inside a private mount namespace that only contains the
shared folders and the system libraries it needs (`tailscale/scripts/taildrive-sudo`).

Wireless ADB: adbd can't listen on one interface, so the module firewalls the port (lets in
loopback and `tailscale0`, drops the rest) before opening it, and re-applies both at boot. Turn
off other wireless-ADB modules or `adb tcpip` setups; the page warns when one has left the port
open on every network. Also usable from a root shell: `sh /data/adb/tailscale/scripts/adb-tailnet
on [port] | off | status`.

Updates: the page looks up the latest release of
[Kristovich/tailscale-android-cli](https://github.com/Kristovich/tailscale-android-cli) (the
same builds the installer uses; a daily job there builds each new stable Tailscale release) and installs it only when the download's SHA-256 matches the one
GitHub lists. If the new tailscaled doesn't start, the old one is put back; the previous version
is kept so you can go back to it.

Open it from:
- **KernelSU / APatch**: the module's WebUI entry in the manager's module list.
- **Magisk**: install [WebUI X Portable](https://github.com/MMRLApp/WebUI-X-Portable)
  (`com.dergoogler.mmrl.wx`) or [MMRL](https://github.com/MMRLApp/MMRL) and open the module there.
- **The Action button** (Magisk / KernelSU / APatch): opens the WebUI in WebUI X / MMRL when
  installed, otherwise prints the daemon status, Tailscale IP and how to open the WebUI.

All WebUI actions go through `/data/adb/tailscale/scripts/webui.sh`
([contract](docs/webui-api.md)); you can call it yourself, e.g.
`su -c sh /data/adb/tailscale/scripts/webui.sh state`.

## How it runs

- Daemon: `tailscaled -no-logs-no-support` in kernel TUN mode (`tailscale0`), set by
  `TS_DAEMON_CMD` in `/data/adb/tailscale/settings.sh`.
- The bundled build of [tailscale-android-cli](https://github.com/Kristovich/tailscale-android-cli)
  (anasfanani's Android patch, ported to current Tailscale releases) uses `/data/adb/tailscale/` for its state (`tailscaled.state`), socket (`tailscaled.sock`),
  certs and DERP map cache. `tailscale` is a symlink to `tailscaled`.
- Logs: `/data/adb/tailscale/run/tailscaled.log` (daemon, previous run in `.bak`) and
  `/data/adb/tailscale/run/runs.log` (service script).
- Boot: `service.sh` (in the module or `/data/adb/service.d/tailscaled_service.sh`) waits for
  boot to finish, then runs `scripts/start.sh`. That starts `tailscaled` unless the module is
  disabled or start on boot is off, and starts an `inotifyd` watcher on the module directory
  for the live enable/disable toggle. busybox (Magisk / KernelSU / APatch) is used when
  present, toybox otherwise. Without any `inotifyd` the toggle only takes effect at reboot.

### Start on boot

Start on boot is on by default. Turn it off in the WebUI, or create the flag file:

```sh
su -c touch /data/adb/tailscale/autostart.disabled   # off
su -c rm /data/adb/tailscale/autostart.disabled      # on
```

This only affects boot. The daemon can still be started by hand or from the WebUI.

## Commands

| Command | Purpose |
| --- | --- |
| `tailscale …` | The Tailscale CLI (`login`, `up`, `down`, `set`, `status`, `ping`, `netcheck`, …). See the [CLI docs](https://tailscale.com/kb/1080/cli). |
| `tailscaled.service start\|stop\|restart` | Manage the daemon. |
| `tailscaled.service status [summary\|peer\|exit-node\|all]` | Daemon / backend / peer summary (uses `jq`; without it, plain `tailscale status`). |
| `tailscaled.service log daemon\|service` | Follow the daemon log / show the service log. |
| `tailscaled.service help [all]` | Help. |

They are in `PATH` through the module's `system/bin` after a reboot (or under `/dev/` right
after install).

## Usage examples

```sh
su -c tailscale login                                   # login.tailscale.com
su -c tailscale login --login-server=https://hs.example # Headscale / custom control server
su -c tailscale set --accept-routes=true                # use subnet routes from other nodes
su -c tailscale set --exit-node=100.64.0.1              # route internet traffic via an exit node
su -c tailscale set --exit-node=                        # stop using it
su -c tailscale set --ssh=true                          # Tailscale SSH into this device
su -c tailscale ip -4
```

**ADB over Tailscale:** `su -c 'setprop service.adb.tcp.port 5555; stop adbd; start adbd'`,
then `adb connect <tailscale-ip>:5555` from another tailnet device.

## Troubleshooting

1. `su -c tailscaled.service status`: is the daemon running, and is the backend `Running`?
2. `su -c tailscaled.service restart`, reproduce the problem, then look at
   `/data/adb/tailscale/run/tailscaled.log`.
3. If name resolution breaks after login, try `su -c tailscale set --accept-dns=false`.
4. Using an exit node 24/7 costs battery.

Fork-specific problems (WebUI, Action button, start on boot):
[issues here](https://github.com/Kristovich/magisk-tailscaled/issues). For the original module
see [upstream issues](https://github.com/anasfanani/Magisk-Tailscaled/issues) and its
[Telegram discussion](https://t.me/systembinsh/158).

## Credits

- [Anas Fanani (anasfanani)](https://github.com/anasfanani): original author of Magisk-Tailscaled
  and of the tailscale-android-cli Android patch (ported to newer Tailscale releases in
  [Kristovich/tailscale-android-cli](https://github.com/Kristovich/tailscale-android-cli)).
- [Tailscale Inc & AUTHORS](https://github.com/tailscale/tailscale): Tailscale.
- [John Wu & Authors](https://github.com/topjohnwu/Magisk): Magisk.
- [jq-build-for-android](https://github.com/theshoqanebi/jq-build-for-android): jq for Android.
- [MMRLApp](https://github.com/MMRLApp): WebUI X Portable / MMRL.

## Disclaimer

Not affiliated with Tailscale Inc. This is a third-party module provided as-is. Use it at your
own risk; the authors are not responsible for any damage to your device.

## License

Released under the [BSD 3-Clause License](/LICENSE) (© 2023 ANASFANANI & AUTHORS).
