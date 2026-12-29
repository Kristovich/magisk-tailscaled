# WebUI backend contract

The WebUI (`webroot/`) never builds shell pipelines itself. Every call goes through one root
script installed at:

    /data/adb/tailscale/scripts/webui.sh   (source: tailscale/scripts/webui.sh)

The page runs it with `ksu.exec("sh /data/adb/tailscale/scripts/webui.sh <cmd> [args]")`.
The script sources `settings.sh` (PATH, TS_* variables), so callers never depend on the
module's `system/bin` mount being active. It is POSIX sh (verified under Android mksh/toybox
and busybox ash with `ASH_STANDALONE=1`) and does not need jq or busybox.

Arguments that come from user input (hostname, routes, login server, auth key, ping target)
are passed by the page as single-quoted shell words with `'` escaped as `'\''`. The script
still treats them as data: it never uses `eval`, always quotes expansions, and validates them
(see each command). Every validator rejects embedded newlines before its pattern check,
since grep matches line by line. Unquoted input would be re-parsed by the calling shell before the script
ever sees it, so quoting on the page side is mandatory.

## Output rules

- Commands marked **JSON** print exactly one JSON object on stdout and exit 0, even on failure
  (failure is reported inside the object). Nothing else reaches stdout. It is one line, except
  `state`, which embeds the pretty-printed `status`/`prefs` verbatim and so spans many lines.
  Exception: an unknown command prints `{"ok":false,"output":"unknown command: X"}` and exits 2.
- Commands marked **text** print plain text (stdout+stderr merged) and exit with the
  underlying command's status. Usage errors print a `usage: …` line and exit 2.
- No ANSI colour codes in any output: settings.sh only defines colours when stdout is a TTY.
- Text fields inside JSON are escaped by an awk escaper (backslash, quote, every control
  character; newlines become `\n`). Log lines contain UTF-8 symbols such as `✔ ✘ ⚠️`.
- Every command finishes in under ~10 s except `daemon restart` (stop ≤ 5 s + start ≈ 3 s,
  ~7–8 s observed; use a page timeout ≥ 15 s). `tailscale status`, `debug prefs`, `ping`,
  `netcheck`, `up/down/set/logout` run under `timeout`.
- Commands that talk to tailscaled (`up`, `down`, `set`, `logout`, `login`) return
  `{"ok":false,"output":"tailscaled is not running"}` when the daemon is down.

## Commands

### `state` (JSON) — the single polling call

```json
{
  "ok": true,
  "module":  { "id": "magisk-tailscaled", "version": "v2.1.0.0", "versionCode": "02010000" },
  "daemon":  { "running": true, "pid": 1234, "startedAt": 1764288000 },
  "autostart": true,
  "binary":  { "version": "1.98.8", "long": "1.98.8-android-amd64-dev" },
  "status":  { /* raw `tailscale status --json`, or null when the daemon is down/unreachable */ },
  "prefs":   { /* raw `tailscale debug prefs`, or null */ },
  "login":   { "pending": false, "url": null, "error": null }
}
```

- `module.*` fields come from module.prop; each is null if module.prop is missing.
- `daemon.running`/`pid`: first process whose command line starts with `$TS_DAEMON_CMD`
  (`pgrep -f "^$TS_DAEMON_CMD"`). `daemon.startedAt` is a Unix timestamp (seconds, from
  `/proc/<pid>/stat` + boot time) or null.
- `binary` is null when the tailscale CLI cannot run; `version` is the first line of
  `tailscale version`, `long` its `long version:` line.
- `status` / `prefs` are embedded verbatim (each bounded by a 4 s timeout). If a command fails,
  times out, or its output is not a complete `{…}` object, `null` is embedded, never partial
  text. They are always null while the daemon is stopped. Right after `daemon start` the
  socket may need a moment; treat a running daemon with null status as "starting".
- `prefs` comes from the LocalAPI with keys stripped: `prefs.Config` (the Persist block) holds
  zeroed `privkey:000…` values plus `UserProfile.LoginName`; no secrets reach the page.
- `login` reflects the most recent `login` command:
  - `pending`: that background `tailscale login` is still alive.
  - `url`: first `http(s)://` URL it printed, **only while pending** (null otherwise, so a stale
    URL from an earlier login is never offered). `status.AuthURL` carries the same URL while
    the backend waits for approval; prefer it and fall back to `login.url`. With headscale the
    URL is plain `http://…/register/<id>`.
  - `error`: last non-empty output line if it exited non-zero (for example
    `backend error: handling register with auth key: failed to parse auth-key: …`), else null.
    Always null while `status.BackendState` is `Running`, so an old failure is not shown.

Fields of the raw JSON that the page can rely on (observed with tailscale 1.98.8):
`status.BackendState` (observed `NeedsLogin` / `Stopped` / `Running`; tailscale can also report
`NoState`, `Starting`, `NeedsMachineAuth`),
`status.AuthURL`, `status.TailscaleIPs`, `status.Self.{HostName,DNSName,TailscaleIPs,Online}`,
`status.Peer{<nodekey>: {ID,HostName,DNSName,OS,Online,TailscaleIPs,ExitNode,ExitNodeOption,…}}`
(`Peer` is null when logged out), `status.ExitNodeStatus` (`{ID,Online,TailscaleIPs}`, absent
when no exit node), `status.CurrentTailnet` (null when logged out), `status.Health[]`;
`prefs.{ControlURL,RouteAll,CorpDNS,ShieldsUp,RunSSH,RunWebClient,WantRunning,LoggedOut,
Hostname,ExitNodeID,ExitNodeIP,ExitNodeAllowLANAccess,AdvertiseRoutes,AutoUpdate.{Check,Apply}}`.
`set --exit-node=<ip>` is stored as `ExitNodeID` (the peer's `ID`), with `ExitNodeIP` empty.
`--advertise-exit-node` shows up as `AdvertiseRoutes: ["0.0.0.0/0","::/0"]`.

### `daemon start|stop|restart` (JSON)
Runs `tailscaled.service <action>`. Returns `{ "ok": bool, "running": bool, "log": "<service
log lines written by this call>" }`. Observed: `start` ≈ 3.2 s (fixed 3 s settle), `stop` ≈ 3 s,
`restart` ≈ 7–8 s. Any other argument: `{"ok":false,"running":…,"log":"usage: …"}`.

### `autostart on|off` (JSON)
Controls whether `start.sh` starts tailscaled at boot, via the flag file
`/data/adb/tailscale/autostart.disabled` (present = off). Independent of the module's
`disable` file (which still stops/starts the daemon live via the inotify watcher). The flag
survives module upgrades. Returns `{ "ok": true, "autostart": bool }`; a bad argument returns
`{"ok":false,"autostart":…,"output":"usage: autostart on|off"}`.

### `up` / `down` (JSON)
`up` sets WantRunning=true **without resetting any other pref**. Implementation: a bare
`tailscale up` (no flags). For a logged-in node the CLI takes its "simple up" path, which only
edits WantRunning; verified on device that RouteAll, Hostname, CorpDNS and
ExitNodeAllowLANAccess survive `down` → `up` (≈ 0.3 s). On a node in `NeedsLogin`, `up`
refuses with `{"ok":false,"output":"not logged in, use login first"}` instead of starting an
interactive login. When BackendState is already `Running`, `up` returns
`{"ok":true,"output":"already running"}` without calling the CLI: a bare `tailscale up` on a
running node with a custom control server (e.g. headscale) fails with `can't change
--login-server without --force-reauth` (observed), because the CLI compares against the default
login server. `down` = `tailscale down` (BackendState becomes `Stopped`, prefs kept).
Returns `{ "ok": bool, "output": "…" }`.

### `set <flag>…` (JSON)
Passthrough to `tailscale set <flag>…`, several flags per call allowed, with an allow-list:

- boolean: `--accept-dns --accept-routes --shields-up --ssh --advertise-exit-node
  --exit-node-allow-lan-access --webclient --auto-update`, as `--flag=true|false` (bare
  `--flag` means `=true`).
- value: `--exit-node= --hostname= --advertise-routes=` as `--flag=value`; the value must be
  empty (clears it, e.g. `--exit-node=`) or match `[A-Za-z0-9._:/,-]*` without a leading `-`.

Unknown flags or a bare value flag: `{ "ok": false, "output": "flag not allowed" }`; bad
values: `{"ok":false,"output":"invalid value for --<flag>…"}`. Returns
`{ "ok": bool, "output": "…" }`. `--webclient=true` prints
`Web interface now running at <ip>:5252` in `output`. All eight booleans were toggled on and off
on device and confirmed in `prefs`.

### `login [--login-server=URL] [--auth-key=KEY] [--hostname=NAME]` (JSON)
Starts `tailscale login --timeout=15m [flags]` detached (setsid) in the background, output to
`/data/adb/tailscale/run/login.log` (pid in `login.pid`, exit code in `login.rc`). A previous
pending login started this way is killed first. Returns `{ "ok": true }` within ~0.1–2 s;
validation failures return `{"ok":false,"output":"…"}`. `--login-server` must be http(s);
`--auth-key` must match `[A-Za-z0-9_:-][A-Za-z0-9_:.-]*`. The page then polls `state` for
`status.AuthURL` / `login.url` and opens it. With an auth key the node reached `Running`
within ~1 s.

Important CLI behaviour: `tailscale login` always switches to a **new, empty profile** first
(`SwitchToEmptyProfile`). So:
- prefs set before login (hostname, accept-routes, …) do not carry over. Pass `--hostname` to
  `login`, or call `set` once `BackendState` is `Running`.
- Running `login` while already logged in adds a second profile. If that login fails, the node
  sits in `NeedsLogin` on the empty profile; the old one still exists (`tailscale switch
  --list`). Show `login` only when not logged in, or warn.
- After `logout` the profile is removed and prefs return to defaults (`Hostname: ""`,
  `ControlURL: ""`).

### `logout` (JSON)
`tailscale logout` (≈ 1.2 s). Returns `{ "ok": bool, "output": "…" }`.

### `ping <host>` (text)
`tailscale ping -c 3 --timeout=3s <host>` (bounded at 11 s). `<host>` must match
`[A-Za-z0-9_][A-Za-z0-9._:-]*` (tailnet IP or MagicDNS/host name). The CLI stops at the first
direct pong, so usually one line: `pong from thinkpad-x1 (100.64.0.2) via 172.21.0.4:32886 in 3ms`.

### `netcheck` (text)
`tailscale netcheck` (bounded at 10 s; ~0.2 s observed). Multi-line report with tab-indented
lines.

### `log daemon|service [lines]` (text)
Last N (default 200, 1–5000) lines of `run/tailscaled.log` or `run/runs.log`. NUL bytes are
stripped: tailscaled's logtail lines contain a literal NUL (`[v\0JSON]`), which appears as
`[vJSON]`. `runs.log` is cleared at every boot by start.sh.

### `serve status|add|remove|reset` (JSON)
Manages background (`--bg`) Tailscale Serve config, which tailscaled keeps in its state, so
it survives daemon restarts.

- `serve status` → `{"ok":true,"config":{…}}`: raw `tailscale serve status --json`, `{}` when
  nothing is served. Shape (observed on 1.98.8): `TCP{<port>:{HTTP|HTTPS:true}}` for web ports,
  `TCP{<port>:{TCPForward:"host:port",TerminateTLS?}}` for TCP forwards, and
  `Web{"<dnsname>:<port>":{Handlers{<path>:{Proxy|Path|Text}}}}`; `AllowFunnel{"<dnsname>:<port>":true}`
  if Funnel was turned on elsewhere. A directory handler's path gets a trailing `/` (`/files/`).
  Daemon down: `{"ok":false,"config":null,"output":"tailscaled is not running"}`.
- `serve add --proto=http|https|tcp|tls-terminated-tcp --port=1-65535 [--path=/x] --target=T`
  runs `tailscale serve --bg --<proto>=<port> [--set-path=<path>] <target>` (20 s bound).
  `--path` only for http/https, `^/[A-Za-z0-9._~/-]*$`. `--target`: no leading `-`, not
  `off`/`reset`/`status`, characters `[A-Za-z0-9._~/:+@%=-]` (a port, `host:port`,
  `http(s)://…`, `https+insecure://…`, `tcp://host:port`, or an absolute file/folder path).
  `ok` is true only when the CLI exits 0 **and** the port then appears in the config: on a
  tailnet without HTTPS certificates the CLI may print an enable link and exit 0 without
  serving. The same proto+port+path replaces the existing handler silently (the page asks
  first). Observed errors: Headscale + HTTPS → `error enabling https feature: error 501 Not
  Implemented`; TCP on a port that serves web → `cannot serve TCP; already serving web on 80…`;
  a missing path → `failed apply web serve: invalid path`.
- `serve remove --proto=… --port=… [--path=…]` → `tailscale serve --bg --<proto>=<port>
  [--set-path] off`. Pass the handler path exactly as in `status` (`/files/`, not `/files`);
  `/` or empty means the root handler. Unknown handler: `failed to remove web serve: handler does not exist`.
- `serve reset` → `tailscale serve reset` (everything).

Web handlers are matched by host name: `http://<magicdns-name>:<port>/` works, the bare
Tailscale IP gets a 404. TCP forwards answer on the IP as well. Verified on the emulator
(kernel TUN mode) from a peer for HTTP proxy, folder and TCP forward.

### `drive share|unshare|rename` (JSON)
Manages Taildrive shares. The list is not a command of its own: it is `prefs.DriveShares` in
`state` (`[{"name","path","who"}]`, `null`/absent when there are none; `who` is always `root`).
Sharing needs the `drive:share` node attribute (`status.Self.CapMap["drive:share"]`); peers
also need a `tailscale.com/cap/drive` grant to reach the share. Peers see each share over
WebDAV at `http://100.100.100.100:8080/<tailnet-domain>/<machine>/<share>/`.

- `drive share <name> <path>` → `tailscale drive share`. The name is trimmed and lowercased,
  then must match `^[a-z0-9_() ]+$` (tailscale's own rule: no `-` or `.`). The path must be one
  line, absolute and not `/`. The same name replaces the existing share. `output` is the CLI's
  text, e.g. `Sharing "/data/local/tmp/My Docs" as "my docs"`.
- `drive unshare <name>` → `tailscale drive unshare`. Unknown name: `404 Not Found: share not found`.
- `drive rename <old> <new>` → `tailscale drive rename`; both names go through the same rule.

Observed errors: missing folder → `400 Bad Request: stat /x: no such file or directory`; no
node attribute → `Access denied: taildrive sharing not enabled, please add the attribute
"drive:share" to this node in your ACLs' "nodeAttrs" section`.

tailscaled serves the files from a child process it starts through `sudo`, and refuses to run
it as root. `tailscaled.service` puts `scripts/taildrive-sudo` first on the daemon's PATH (as
`libexec/sudo`); the shim accepts only that call and runs the file server as root inside a
private mount namespace whose root holds only the shared folders, `/system`, `/apex`,
`/linkerconfig`, four device nodes and the binary. Symlinks in a share that point outside it
(absolute or via `/proc/1/root`) get a 404. Verified on the emulator from a peer: read, write
(PUT), a name with spaces, rename, unshare, and no mounts leaking into the host namespace.

### `adb status|on|off|revoke` (JSON) — wireless ADB on the tailnet only
Backed by `scripts/adb-tailnet` (also usable directly: `adb-tailnet on [port] | off | status |
boot | check`). adbd's TCP mode (`service.adb.tcp.port`) listens on every interface and can't
be bound to one address, so the port is firewalled: chain `ts_adb` (iptables and ip6tables)
RETURNs for `-i lo` and `-i tailscale0` and DROPs the rest, hooked from `INPUT` with
`-p tcp --dport <port>`. tailscaled's own `ts-input` chain (inserted ahead of it when the daemon
starts) accepts `tailscale0` traffic first, which is fine: everything else still reaches the
DROP. The firewall goes up before adbd listens and comes down only after adbd has let go of the
port. adbd is restarted with `setprop ctl.restart adbd`: `stop adbd; start adbd` from an adb
shell kills its own caller before the start. The port lives in a non-persistent property, so a
reboot clears it; `start.sh` runs `adb-tailnet boot` when `$TS_DIR/adb-tailnet.port` exists
(written with `sync`; an empty or missing file leaves ADB off).

- `adb status` → `{"ok":true,"enabled","port","managed","firewall","exposed","adbd","usbDebugging","tun","keys":[{"id","name"}]}`.
  Runs `adb-tailnet check` first (re-adds the firewall if ours is on and the rules vanished, e.g.
  netd flushed `INPUT`). `port`: what adbd is told to listen on (`service.adb.tcp.port`, else
  `persist.adb.tcp.port`), `null` when off. `managed`: the port this module turned on, `null`
  if not ours. `enabled` = managed, listening on it and firewalled. `exposed` = listening with
  no firewall (another module or `adb tcpip`): reachable on every network. `keys`: entries of
  `/data/misc/adb/adb_keys`, `id` = first 12 hex of sha256 of the key, `name` = its comment
  (`user@host`) or null. Emulator note: adbd there listens on 5555 by default without the
  property, which `port` doesn't report.
- `adb on [--port=N]` (default 5555) → firewall, then `service.adb.tcp.port=N` and an adbd
  restart. Called from an adb shell, the session drops at the restart (after everything is
  done). Also the "restrict to tailnet" fix for an `exposed` port: same port, firewall added.
- `adb off` → `service.adb.tcp.port=-1` (not empty, which would fall back to
  `persist.adb.tcp.port`), adbd restart, wait up to 10 s for the port to close, firewall down.
  From an adb shell it moves itself out of adbd's cgroup first (`leave_adbd_cgroup` in
  settings.sh) so it survives the restart.
- `adb revoke --id=ID` → removes that key from `adb_keys` (rewritten in place: owner, mode and
  SELinux label kept) and restarts adbd to drop its sessions. Replies before the restart.

`tailscaled.service start` also calls `leave_adbd_cgroup`, so a daemon started from an adb shell
isn't killed by the next adbd restart. Verified on the emulator (kernel TUN) with a Headscale
peer: tailnet `adb connect 100.64.0.2:5555` works; the same port through the emulator's eth0
(console `redir`) is dropped; on/off from an adb shell; tailscaled keeps its PID across adbd
restarts; persistence across `adb reboot` with the firewall up before the port opens.

### `update status|apply|rollback` (JSON) — replace the tailscaled binary
Binaries come from `Kristovich/tailscale-android-cli` releases (as in the installer), asset
`tailscale_<ver>_<arch>.tgz` holding one `tailscaled`; arch from `ro.product.cpu.abi`
(`arm64*` → arm64, `armeabi*` → arm, `x86_64*` → amd64 (emulators), anything else → none). The page looks up
`https://api.github.com/repos/Kristovich/tailscale-android-cli/releases/latest` itself (the
WebView validates TLS; busybox wget doesn't; GitHub allows CORS) and passes the asset URL and
the asset's `digest` (`sha256:<hex>`). The shell downloads (curl if present, else wget, else
busybox wget) and installs only if the sha256 matches.

- `update status` → `{"ok":true,"repo","arch","current","previous","running","rc","log"}`.
  `current`/`previous`: first line of `<binary> --version` for `bin/tailscaled` and the kept
  copy `$TS_DIR/update/prev/tailscaled` (null if none). `running` while a job runs; `rc` of
  the last job: 0 done, 1 failed with nothing changed, 2 the new binary didn't start and the
  old one is back, 3 rollback failed too. `log`: the job's steps (last 40 lines), the last
  line is the outcome sentence.
- `update apply --url=URL --sha256=HEX` → starts a detached job (`_update_run`), replies
  `{"ok":true,"output":"started"}`. URL must be exactly
  `https://github.com/Kristovich/tailscale-android-cli/releases/download/<tag>/tailscale_<ver>_<arch>.tgz`
  for this phone's arch; HEX 64 lowercase hex. The job: download → sha256 → extract
  `tailscaled` → `--version` must equal `<ver>` (catches wrong-arch binaries) → copy the
  current binary to `update/prev/` → stop the daemon if running → atomic rename into `bin/`
  (0755, `u:object_r:system_file:s0`) → start → healthy = daemon up, CLI answers, version
  matches, within 20 s. Not healthy → the old binary goes back in and restarts (rc 2). A daemon
  that was stopped stays stopped.
- `update rollback` → same job with the kept copy; afterwards the replaced binary becomes the
  kept copy, so it can go forward again.
- Refusals: `no tailscaled build for this CPU (<abi>)`, `invalid --url (…)`, `invalid --sha256`,
  `an update is already running`, `no previous version to go back to`.

Each copy is named `tailscaled` in its own directory: this build creates a
`tailscale -> <own name>` symlink next to itself whenever it runs (even `--version`).
Verified on the emulator: real GitHub download through Magisk v31.1's busybox wget (redirect,
sha256 match; the arm64 binary then refused on x86_64 with nothing changed); install of a good
binary; a broken binary rolled back automatically (rc 2) with the daemon back on its tailnet IP;
manual rollback.

### `open <url>` (JSON)
Opens an http(s) URL in the default browser via `am start -a android.intent.action.VIEW -d
<url>`. Rejects anything not starting with `http://` or `https://`, or containing whitespace,
quotes, backslashes, `<>` or backticks. `ok` is false when `am` exits non-zero or prints
`Error`/`Exception`; `output` is am's text, for example
`Error: Activity not started, unable to resolve Intent …` when no browser is installed.
