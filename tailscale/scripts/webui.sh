#!/system/bin/sh
# WebUI backend for magisk-tailscaled. The contract is docs/webui-api.md.
#
#   sh /data/adb/tailscale/scripts/webui.sh <command> [args...]
#
# POSIX sh (mksh on Android, busybox ash under Magisk). No jq: raw tailscale JSON is embedded
# verbatim and text fields go through json_str. User-supplied arguments are validated and passed
# as single argv words, never eval'ed.

DIR=$(dirname "$(realpath "$0" 2>/dev/null || echo "$0")")
# shellcheck source=../settings.sh
. "$DIR"/../settings.sh

# Older Android builds ship no awk in toybox; fall back to the busybox applet.
command -v awk >/dev/null 2>&1 || awk() { bb awk "$@"; }

# grep checks work line by line, so every validator rejects embedded newlines first.
NL='
'
one_line() {
  case "$1" in
    *"$NL"*) return 1 ;;
  esac
  return 0
}
set +e

WEBUI_SH="$DIR/webui.sh"
LOGIN_LOG="${TS_RUN_DIR}/login.log"
LOGIN_PID="${TS_RUN_DIR}/login.pid"
LOGIN_RC="${TS_RUN_DIR}/login.rc"

# ---------------------------------------------------------------- helpers

# tmo SECONDS cmd...: run cmd bounded by `timeout` (when available).
tmo() {
  if command -v timeout >/dev/null 2>&1; then
    timeout "$@"
  else
    shift
    "$@"
  fi
}

# json_str TEXT: print TEXT as a JSON string literal (quotes included). Escapes backslash, quote
# and every control character; newlines become \n. Uses only string-literal escapes in awk (no
# gsub replacement strings, whose backslash handling differs between awks).
json_str() {
  printf '%s' "$1" | awk '
BEGIN {
  for (i = 1; i < 32; i++) esc[sprintf("%c", i)] = sprintf("\\u%04x", i)
  esc["\t"] = "\\t"; esc["\r"] = "\\r"; esc["\\"] = "\\\\"; esc["\""] = "\\\""
  printf "\""
}
{
  if (NR > 1) printf "\\n"
  out = ""; n = length($0)
  for (i = 1; i <= n; i++) { c = substr($0, i, 1); if (c in esc) out = out esc[c]; else out = out c }
  printf "%s", out
}
END { printf "\"" }'
}

# json_str_or_null TEXT: json_str, or null for empty TEXT.
json_str_or_null() {
  if [ -n "$1" ]; then json_str "$1"; else printf 'null'; fi
}

# json_bool: print true/false from the exit status of "$@".
json_bool() {
  if "$@"; then printf 'true'; else printf 'false'; fi
}

# json_obj_or_null TEXT: TEXT verbatim if it looks like a complete JSON object, else null.
json_obj_or_null() {
  case "$1" in
    '{'*'}') printf '%s' "$1" ;;
    *) printf 'null' ;;
  esac
}

# reply OK OUTPUT: {"ok":OK,"output":"..."}
reply() {
  printf '{"ok":%s,"output":%s}\n' "$1" "$(json_str "$2")"
}

is_uint() {
  case "$1" in '' | *[!0-9]*) return 1 ;; *) return 0 ;; esac
}

daemon_pid() {
  bb pgrep -f "^${TS_DAEMON_CMD}" 2>/dev/null | head -n 1
}

# proc_start_epoch PID: Unix time the process started, or empty.
proc_start_epoch() {
  _stat=$(cat "/proc/$1/stat" 2>/dev/null) || return 0
  _rest=${_stat##*) }
  # shellcheck disable=SC2086
  set -- $_rest
  _ticks=${20}
  _btime=$(awk '/^btime/ { print $2 }' /proc/stat 2>/dev/null)
  _hz=$(getconf CLK_TCK 2>/dev/null)
  is_uint "$_hz" && [ "$_hz" -gt 0 ] || _hz=100
  if is_uint "$_ticks" && is_uint "$_btime"; then
    echo $((_btime + _ticks / _hz))
  fi
}

prop_get() {
  [ -f "$TS_MOD_PROP" ] || return 0
  sed -n "s/^$1=//p" "$TS_MOD_PROP" | head -n 1 | tr -d '\r'
}

# login_pid_alive: our background `tailscale login` is still running.
login_pid_alive() {
  [ -f "$LOGIN_PID" ] || return 1
  _lp=$(cat "$LOGIN_PID" 2>/dev/null)
  is_uint "$_lp" || return 1
  kill -0 "$_lp" 2>/dev/null || return 1
  tr '\0' ' ' <"/proc/$_lp/cmdline" 2>/dev/null | grep -q 'tailscale.* login'
}

# Value check for user data (hostname, exit node, routes): empty, or only [A-Za-z0-9._:/,-]
# and no leading "-".
safe_value() {
  one_line "$1" || return 1
  case "$1" in
    -*) return 1 ;;
  esac
  [ -z "$1" ] || printf '%s' "$1" | grep -q '^[A-Za-z0-9._:/,-]*$'
}

is_http_url() {
  case "$1" in
    http://?* | https://?*) ;;
    *) return 1 ;;
  esac
  # no whitespace, quotes, backslashes or control characters
  one_line "$1" || return 1
  ! printf '%s' "$1" | grep -q '[[:space:][:cntrl:]"\\<>`]'
}

# ---------------------------------------------------------------- commands

cmd_state() {
  pid=$(daemon_pid)
  if [ -n "$pid" ]; then
    running=true
    started=$(proc_start_epoch "$pid")
    status=$(tmo 4 tailscale status --json 2>/dev/null) || status=""
    prefs=$(tmo 4 tailscale debug prefs 2>/dev/null) || prefs=""
  else
    running=false
    started=""
    status=""
    prefs=""
  fi

  bin_version=""
  bin_long=""
  if ver=$(tmo 3 tailscale version 2>/dev/null); then
    bin_version=$(printf '%s\n' "$ver" | head -n 1)
    bin_long=$(printf '%s\n' "$ver" | sed -n 's/^[[:space:]]*long version:[[:space:]]*//p' | head -n 1)
  fi

  login_pending=false
  login_url=""
  login_error=""
  if login_pid_alive; then
    login_pending=true
    login_url=$(awk 'match($0, /https?:\/\/[^[:space:]"]+/) { print substr($0, RSTART, RLENGTH); exit }' "$LOGIN_LOG" 2>/dev/null)
  elif [ -f "$LOGIN_RC" ]; then
    rc=$(cat "$LOGIN_RC" 2>/dev/null)
    # A failed login stops mattering once the node is Running (e.g. logged in another way).
    case "$status" in
      *'"BackendState": "Running"'* | *'"BackendState":"Running"'*) rc=0 ;;
    esac
    if [ "$rc" != 0 ]; then
      login_error=$(awk 'NF { line = $0 } END { print line }' "$LOGIN_LOG" 2>/dev/null)
      [ -n "$login_error" ] || login_error="tailscale login exited with status $rc"
    fi
  fi

  printf '{"ok":true'
  printf ',"module":{"id":%s,"version":%s,"versionCode":%s}' \
    "$(json_str_or_null "$(prop_get id)")" "$(json_str_or_null "$(prop_get version)")" "$(json_str_or_null "$(prop_get versionCode)")"
  printf ',"daemon":{"running":%s,"pid":%s,"startedAt":%s}' "$running" "${pid:-null}" "${started:-null}"
  printf ',"autostart":%s' "$(json_bool test ! -f "$TS_AUTOSTART_DISABLED_FILE")"
  if [ -n "$bin_version" ]; then
    printf ',"binary":{"version":%s,"long":%s}' "$(json_str "$bin_version")" "$(json_str_or_null "$bin_long")"
  else
    printf ',"binary":null'
  fi
  printf ',"status":%s' "$(json_obj_or_null "$status")"
  printf ',"prefs":%s' "$(json_obj_or_null "$prefs")"
  printf ',"login":{"pending":%s,"url":%s,"error":%s}' "$login_pending" "$(json_str_or_null "$login_url")" "$(json_str_or_null "$login_error")"
  printf '}\n'
}

cmd_daemon() {
  case "$1" in
    start | stop | restart) ;;
    *)
      printf '{"ok":false,"running":%s,"log":%s}\n' "$(json_bool test -n "$(daemon_pid)")" "$(json_str "usage: daemon start|stop|restart")"
      return 0
      ;;
  esac
  before=0
  [ -f "$TS_RUN_LOG_FILE" ] && before=$(wc -l <"$TS_RUN_LOG_FILE" | tr -d ' ')
  is_uint "$before" || before=0
  out=$(sh "$DIR/tailscaled.service" "$1" </dev/null 2>&1)
  rc=$?
  logtxt=""
  [ -f "$TS_RUN_LOG_FILE" ] && logtxt=$(tail -n +"$((before + 1))" "$TS_RUN_LOG_FILE")
  [ -n "$out" ] && logtxt="${logtxt:+$logtxt
}$out"
  if [ "$rc" = 0 ]; then ok=true; else ok=false; fi
  printf '{"ok":%s,"running":%s,"log":%s}\n' "$ok" "$(json_bool test -n "$(daemon_pid)")" "$(json_str "$logtxt")"
}

cmd_autostart() {
  case "$1" in
    on) rm -f "$TS_AUTOSTART_DISABLED_FILE" ;;
    off) : >"$TS_AUTOSTART_DISABLED_FILE" ;;
    *)
      printf '{"ok":false,"autostart":%s,"output":%s}\n' "$(json_bool test ! -f "$TS_AUTOSTART_DISABLED_FILE")" "$(json_str "usage: autostart on|off")"
      return 0
      ;;
  esac
  ok=false
  if [ -f "$TS_AUTOSTART_DISABLED_FILE" ]; then
    [ "$1" = off ] && ok=true
  else
    [ "$1" = on ] && ok=true
  fi
  printf '{"ok":%s,"autostart":%s}\n' "$ok" "$(json_bool test ! -f "$TS_AUTOSTART_DISABLED_FILE")"
}

# run_ts SECONDS args...: run tailscale bounded, reply {"ok","output"}.
run_ts() {
  _t=$1
  shift
  if [ -z "$(daemon_pid)" ]; then
    reply false "tailscaled is not running"
    return 0
  fi
  out=$(tmo "$_t" tailscale "$@" </dev/null 2>&1)
  rc=$?
  [ "$rc" = 124 ] && out="${out:+$out
}timed out after ${_t}s"
  if [ "$rc" = 0 ]; then reply true "$out"; else reply false "$out"; fi
}

cmd_up() {
  # A bare `tailscale up` on a logged-in node only sets WantRunning=true (the CLI's "simpleUp"
  # path) and keeps every other pref. On a node that needs login it would start an interactive
  # login instead, so refuse that and let the page use `login`. When already Running it is a
  # no-op: with a custom control server the CLI would otherwise fail with "can't change
  # --login-server without --force-reauth" (it compares against the default login server).
  if [ -z "$(daemon_pid)" ]; then
    reply false "tailscaled is not running"
    return 0
  fi
  st=$(tmo 4 tailscale status --json 2>/dev/null)
  case "$st" in
    *'"BackendState": "NeedsLogin"'* | *'"BackendState":"NeedsLogin"'*)
      reply false "not logged in, use login first"
      return 0
      ;;
    *'"BackendState": "Running"'* | *'"BackendState":"Running"'*)
      reply true "already running"
      return 0
      ;;
  esac
  run_ts 10 up
}

SET_BOOL_FLAGS="accept-dns accept-routes shields-up ssh advertise-exit-node exit-node-allow-lan-access webclient auto-update"
SET_VALUE_FLAGS="exit-node hostname advertise-routes"

cmd_set() {
  if [ $# -eq 0 ]; then
    reply false "usage: set --flag=value..."
    return 0
  fi
  for a in "$@"; do
    case "$a" in
      --*=*)
        name=${a%%=*}
        name=${name#--}
        val=${a#*=}
        ;;
      --*)
        name=${a#--}
        val=true
        ;;
      *)
        reply false "flag not allowed"
        return 0
        ;;
    esac
    case "$name" in
      '' | *[!a-z-]*)
        reply false "flag not allowed"
        return 0
        ;;
    esac
    if case " $SET_BOOL_FLAGS " in *" $name "*) true ;; *) false ;; esac then
      case "$val" in true | false) ;; *)
        reply false "invalid value for --$name (expected true or false)"
        return 0
        ;;
      esac
    elif case " $SET_VALUE_FLAGS " in *" $name "*) true ;; *) false ;; esac && [ "$a" != "--$name" ]; then
      if ! safe_value "$val"; then
        reply false "invalid value for --$name"
        return 0
      fi
    else
      reply false "flag not allowed"
      return 0
    fi
  done
  run_ts 10 set "$@"
}

cmd_login() {
  for a in "$@"; do
    case "$a" in
      --login-server=*)
        is_http_url "${a#*=}" || { printf '{"ok":false,"output":%s}\n' "$(json_str "invalid --login-server (http/https URL expected)")"; return 0; }
        ;;
      --auth-key=*)
        { one_line "${a#*=}" && printf '%s' "${a#*=}" | grep -q '^[A-Za-z0-9_:-][A-Za-z0-9_:.-]*$'; } || { printf '{"ok":false,"output":%s}\n' "$(json_str "invalid --auth-key")"; return 0; }
        ;;
      --hostname=*)
        safe_value "${a#*=}" || { printf '{"ok":false,"output":%s}\n' "$(json_str "invalid --hostname")"; return 0; }
        ;;
      *)
        printf '{"ok":false,"output":%s}\n' "$(json_str "flag not allowed")"
        return 0
        ;;
    esac
  done
  if [ -z "$(daemon_pid)" ]; then
    printf '{"ok":false,"output":%s}\n' "$(json_str "tailscaled is not running")"
    return 0
  fi
  # Replace a previous login started by us.
  if login_pid_alive; then
    kill "$(cat "$LOGIN_PID")" 2>/dev/null
    sleep 1
  fi
  rm -f "$LOGIN_PID" "$LOGIN_RC" "$LOGIN_LOG"
  if command -v setsid >/dev/null 2>&1; then
    setsid sh "$WEBUI_SH" _login_run "$@" </dev/null >/dev/null 2>&1 &
  else
    nohup sh "$WEBUI_SH" _login_run "$@" </dev/null >/dev/null 2>&1 &
  fi
  # wait (max ~2 s) until the worker recorded the tailscale pid
  i=0
  while [ ! -s "$LOGIN_PID" ] && [ "$i" -lt 20 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  printf '{"ok":true}\n'
}

# Internal: runs detached; keeps the tailscale login pid and exit code in run/. The CLI's own
# --timeout bounds the wait for the user to approve the login (killing a `timeout` wrapper would
# leave the CLI running).
cmd_login_run() {
  tailscale login --timeout=15m "$@" >"$LOGIN_LOG" 2>&1 </dev/null &
  lp=$!
  echo "$lp" >"$LOGIN_PID"
  wait "$lp"
  echo "$?" >"$LOGIN_RC"
}

cmd_ping() {
  host=$1
  if [ $# -ne 1 ] || [ -z "$host" ] || ! one_line "$host" || ! printf '%s' "$host" | grep -q '^[A-Za-z0-9_][A-Za-z0-9._:-]*$'; then
    echo "usage: ping <tailscale-ip|hostname>"
    return 2
  fi
  tmo 11 tailscale ping -c 3 --timeout=3s "$host" </dev/null 2>&1
}

cmd_netcheck() {
  tmo 10 tailscale netcheck </dev/null 2>&1
}

cmd_log() {
  lines=${2:-200}
  if ! is_uint "$lines" || [ "$lines" -lt 1 ] || [ "$lines" -gt 5000 ]; then
    echo "usage: log daemon|service [lines 1-5000]"
    return 2
  fi
  case "$1" in
    daemon) f=$TS_LOG_FILE ;;
    service) f=$TS_RUN_LOG_FILE ;;
    *)
      echo "usage: log daemon|service [lines]"
      return 2
      ;;
  esac
  if [ ! -f "$f" ]; then
    echo "no log yet: $f"
    return 1
  fi
  # tailscaled's logtail lines contain a literal NUL ("[v\0JSON]"); strip NULs for text callers.
  tail -n "$lines" "$f" 2>&1 | tr -d '\000'
}

cmd_open() {
  url=$1
  if [ $# -ne 1 ] || ! is_http_url "$url"; then
    reply false "only http:// and https:// URLs are allowed"
    return 0
  fi
  out=$(tmo 5 am start -a android.intent.action.VIEW -d "$url" </dev/null 2>&1)
  rc=$?
  # am reports failures on a line of their own; the echoed intent may contain any text
  if printf '%s\n' "$out" | grep -qE '^(Error|Exception|java\.)'; then rc=1; fi
  if [ "$rc" = 0 ]; then reply true "$out"; else reply false "$out"; fi
}

# serve status | add --proto=P --port=N [--path=/x] --target=T | remove --proto=P --port=N [--path=/x] | reset
# Only background (--bg) serve config is managed; it persists in tailscaled's state.
cmd_serve() {
  sub=$1
  [ $# -gt 0 ] && shift
  case "$sub" in
    status)
      if [ -z "$(daemon_pid)" ]; then
        printf '{"ok":false,"config":null,"output":%s}\n' "$(json_str "tailscaled is not running")"
        return 0
      fi
      cfg=$(tmo 5 tailscale serve status --json </dev/null 2>&1)
      rc=$?
      case "$cfg" in
        '{'*'}') printf '{"ok":true,"config":%s}\n' "$cfg" ;;
        *)
          [ "$rc" = 0 ] && [ -z "$cfg" ] && { printf '{"ok":true,"config":{}}\n'; return 0; }
          printf '{"ok":false,"config":null,"output":%s}\n' "$(json_str "$cfg")"
          ;;
      esac
      return 0
      ;;
    reset)
      run_ts 10 serve reset
      return 0
      ;;
    add | remove) ;;
    *)
      reply false "usage: serve status|add|remove|reset"
      return 0
      ;;
  esac

  proto="" port="" path="" target=""
  for a in "$@"; do
    case "$a" in
      --proto=*) proto=${a#*=} ;;
      --port=*) port=${a#*=} ;;
      --path=*) path=${a#*=} ;;
      --target=*) target=${a#*=} ;;
      *)
        reply false "flag not allowed"
        return 0
        ;;
    esac
  done
  case "$proto" in
    http | https | tcp | tls-terminated-tcp) ;;
    *)
      reply false "invalid --proto (http, https, tcp or tls-terminated-tcp)"
      return 0
      ;;
  esac
  if ! is_uint "$port" || [ "${#port}" -gt 5 ] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    reply false "invalid --port (1-65535)"
    return 0
  fi
  if [ -n "$path" ]; then
    case "$proto" in
      http | https) ;;
      *)
        reply false "--path only applies to http and https"
        return 0
        ;;
    esac
    if ! one_line "$path" || ! printf '%s' "$path" | grep -q '^/[A-Za-z0-9._~/-]*$'; then
      reply false "invalid --path (letters, digits and . _ ~ / - after a leading /)"
      return 0
    fi
  fi
  set -- --bg "--$proto=$port"
  [ -n "$path" ] && [ "$path" != / ] && set -- "$@" "--set-path=$path"
  if [ "$sub" = remove ]; then
    run_ts 15 serve "$@" off
    return 0
  fi

  # target: a port, host:port, URL (http, https, https+insecure, tcp), or an absolute path.
  case "$target" in
    '' | -* | off | reset | status)
      reply false "invalid --target"
      return 0
      ;;
  esac
  if ! one_line "$target" || ! printf '%s' "$target" | grep -q '^[A-Za-z0-9._~/:+@%=-]*$'; then
    reply false "invalid --target"
    return 0
  fi
  if [ -z "$(daemon_pid)" ]; then
    reply false "tailscaled is not running"
    return 0
  fi
  # HTTPS on a tailnet without certificates either fails (headscale: 501), waits for an admin to
  # enable it, or prints an enable link and exits 0 without serving. Confirm the port is in the
  # config before reporting success; the CLI output (with any link) goes back to the page.
  out=$(tmo 20 tailscale serve "$@" "$target" </dev/null 2>&1)
  rc=$?
  [ "$rc" = 124 ] && out="${out:+$out
}timed out after 20s"
  if [ "$rc" = 0 ] && tmo 5 tailscale serve status --json </dev/null 2>/dev/null | grep -q "\"$port\""; then
    reply true "$out"
  else
    reply false "$out"
  fi
}

# drive_name NAME: tailscale's share-name rules (drive.NormalizeShareName): trimmed, lowercased,
# then only a-z 0-9 _ ( ) and space. Prints the normalized name or fails.
drive_name() {
  one_line "$1" || return 1
  _n=$(printf '%s' "$1" | tr 'A-Z' 'a-z' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  [ -n "$_n" ] || return 1
  printf '%s' "$_n" | grep -q '^[a-z0-9_() ]*$' || return 1
  printf '%s' "$_n"
}

# drive share <name> <path> | unshare <name> | rename <old> <new>
# Shares live in prefs.DriveShares (see `state`). Serving needs the drive:share node attribute;
# the file server runs jailed (scripts/taildrive-sudo).
cmd_drive() {
  sub=$1
  [ $# -gt 0 ] && shift
  case "$sub:$#" in
    share:2 | rename:2 | unshare:1) ;;
    *)
      reply false "usage: drive share <name> <path> | unshare <name> | rename <old> <new>"
      return 0
      ;;
  esac
  if ! name=$(drive_name "$1"); then
    reply false "invalid share name (letters, digits, spaces, _ ( and ))"
    return 0
  fi
  case "$sub" in
    unshare)
      run_ts 10 drive unshare "$name"
      ;;
    rename)
      if ! new=$(drive_name "$2"); then
        reply false "invalid new name (letters, digits, spaces, _ ( and ))"
        return 0
      fi
      run_ts 10 drive rename "$name" "$new"
      ;;
    share)
      path=$2
      if ! one_line "$path"; then
        reply false "invalid path"
        return 0
      fi
      case "$path" in
        /) reply false "refusing to share the whole filesystem" ; return 0 ;;
        /*) ;;
        *) reply false "path must be absolute (start with /)" ; return 0 ;;
      esac
      run_ts 10 drive share "$name" "$path"
      ;;
  esac
}

# ---------------------------------------------------------------- wireless ADB

ADB_TAILNET="$DIR/adb-tailnet"
ADB_KEYS=/data/misc/adb/adb_keys

# adb_key_id LINE: short stable id of an adb_keys entry (sha256 of the key part).
adb_key_id() {
  printf '%s' "${1%% *}" | sha256sum | cut -c1-12
}

adb_status_json() {
  sh "$ADB_TAILNET" check >/dev/null 2>&1
  st=$(sh "$ADB_TAILNET" status 2>/dev/null)
  kv() { printf '%s\n' "$st" | sed -n "s/^$1=//p" | head -n 1; }
  listening=$(kv listening)
  managed=$(kv managed)
  fw=$(kv firewall)
  enabled=false
  [ -n "$managed" ] && [ "$listening" = "$managed" ] && [ "$fw" = 1 ] && enabled=true
  exposed=false
  [ -n "$listening" ] && [ "$fw" != 1 ] && exposed=true
  printf '{"ok":true,"enabled":%s,"port":%s,"managed":%s,"firewall":%s,"exposed":%s' \
    "$enabled" "${listening:-null}" "${managed:-null}" "$(json_bool test "$fw" = 1)" "$exposed"
  printf ',"adbd":%s,"usbDebugging":%s,"tun":%s,"keys":[' \
    "$(json_str "$(kv adbd)")" "$(json_bool test "$(kv usb_debugging)" = 1)" "$(json_bool test "$(kv tun)" = 1)"
  sep=""
  if [ -f "$ADB_KEYS" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case "$line" in '' | '#'*) continue ;; esac
      name=${line#* }
      [ "$name" = "$line" ] && name=""
      printf '%s{"id":%s,"name":%s}' "$sep" "$(json_str "$(adb_key_id "$line")")" "$(json_str_or_null "$name")"
      sep=,
    done <"$ADB_KEYS"
  fi
  printf ']}\n'
}

# adb status | on [--port=N] | off | revoke --id=ID
cmd_adb() {
  sub=$1
  [ $# -gt 0 ] && shift
  case "$sub" in
    status)
      adb_status_json
      ;;
    on)
      port=5555
      for a in "$@"; do
        case "$a" in
          --port=*) port=${a#*=} ;;
          *) reply false "flag not allowed"; return 0 ;;
        esac
      done
      if ! is_uint "$port" || [ "${#port}" -gt 5 ] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
        reply false "invalid --port (1-65535)"
        return 0
      fi
      out=$(tmo 20 sh "$ADB_TAILNET" on "$port" </dev/null 2>&1)
      if [ $? = 0 ]; then reply true "$out"; else reply false "$out"; fi
      ;;
    off)
      out=$(tmo 20 sh "$ADB_TAILNET" off </dev/null 2>&1)
      if [ $? = 0 ]; then reply true "$out"; else reply false "$out"; fi
      ;;
    revoke)
      id=""
      for a in "$@"; do
        case "$a" in
          --id=*) id=${a#*=} ;;
          *) reply false "flag not allowed"; return 0 ;;
        esac
      done
      if ! printf '%s' "$id" | grep -qx '[0-9a-f]\{12\}'; then
        reply false "invalid --id"
        return 0
      fi
      [ -f "$ADB_KEYS" ] || { reply false "no authorized computers"; return 0; }
      kept=""
      found=false
      while IFS= read -r line || [ -n "$line" ]; do
        if [ -n "$line" ] && [ "$(adb_key_id "$line")" = "$id" ]; then
          found=true
          continue
        fi
        kept="$kept$line$NL"
      done <"$ADB_KEYS"
      [ "$found" = true ] || { reply false "that computer is not in the list"; return 0; }
      # rewrite in place: keeps the file's owner, mode and SELinux label
      printf '%s' "$kept" >"$ADB_KEYS" || { reply false "could not write $ADB_KEYS"; return 0; }
      # drop sessions that were authorized with the key (init restarts adbd; see adb-tailnet)
      reply true "revoked"
      setprop ctl.restart adbd
      ;;
    *)
      reply false "usage: adb status|on [--port=N]|off|revoke --id=ID"
      ;;
  esac
}

# ---------------------------------------------------------------- tailscaled updates

# Binaries come from the same place the installer gets them.
TS_BIN_REPO="Kristovich/tailscale-android-cli"
TS_BIN="${TS_DIR}/bin/tailscaled"
UPDATE_DIR="${TS_DIR}/update" # staging + the previous binary; outside bin/ (the installer links all of bin/ into system/bin)
# Each copy is named tailscaled in its own directory: this build of tailscaled creates a
# `tailscale -> <its own name>` symlink next to itself whenever it runs, even for --version.
UPDATE_PREV="${UPDATE_DIR}/prev/tailscaled"
UPDATE_LOG="${TS_RUN_DIR}/update.log"
UPDATE_PID="${TS_RUN_DIR}/update.pid"
UPDATE_RC="${TS_RUN_DIR}/update.rc"

# ts_arch: the release asset arch for this CPU, or nothing.
ts_arch() {
  case "$(getprop ro.product.cpu.abi)" in
    arm64*) echo arm64 ;;
    armeabi*) echo arm ;;
    x86_64*) echo amd64 ;; # emulators; the installer itself is arm/arm64 only
  esac
}

# bin_version FILE: first line of `FILE --version`, or nothing.
bin_version() {
  [ -x "$1" ] || return 0
  tmo 5 "$1" --version 2>/dev/null </dev/null | head -n 1 | tr -d '\r'
}

update_running() {
  [ -f "$UPDATE_PID" ] || return 1
  _up=$(cat "$UPDATE_PID" 2>/dev/null)
  is_uint "$_up" && kill -0 "$_up" 2>/dev/null
}

cmd_update_status() {
  running=false
  rc=null
  if update_running; then
    running=true
  elif [ -f "$UPDATE_RC" ]; then
    rc=$(cat "$UPDATE_RC" 2>/dev/null)
    is_uint "$rc" || rc=null
  fi
  log=""
  [ -f "$UPDATE_LOG" ] && log=$(tail -n 40 "$UPDATE_LOG")
  printf '{"ok":true,"repo":%s,"arch":%s,"current":%s,"previous":%s,"running":%s,"rc":%s,"log":%s}\n' \
    "$(json_str "$TS_BIN_REPO")" "$(json_str_or_null "$(ts_arch)")" \
    "$(json_str_or_null "$(bin_version "$TS_BIN")")" "$(json_str_or_null "$(bin_version "$UPDATE_PREV")")" \
    "$running" "$rc" "$(json_str "$log")"
}

# update status | apply --url=URL --sha256=HEX | rollback
# The page looks the release up on the GitHub API itself (the WebView checks TLS; busybox wget
# doesn't), and hands over the asset URL and the sha256 GitHub reports for it. The download is
# only installed when its sha256 matches.
cmd_update() {
  sub=$1
  [ $# -gt 0 ] && shift
  case "$sub" in
    status)
      cmd_update_status
      return 0
      ;;
    apply | rollback) ;;
    *)
      reply false "usage: update status | apply --url=URL --sha256=HEX | rollback"
      return 0
      ;;
  esac
  if update_running; then
    reply false "an update is already running"
    return 0
  fi
  url="" sum=""
  for a in "$@"; do
    case "$a" in
      --url=*) url=${a#*=} ;;
      --sha256=*) sum=${a#*=} ;;
      *) reply false "flag not allowed"; return 0 ;;
    esac
  done
  if [ "$sub" = apply ]; then
    arch=$(ts_arch)
    [ -n "$arch" ] || { reply false "no tailscaled build for this CPU ($(getprop ro.product.cpu.abi))"; return 0; }
    if ! one_line "$url" || ! printf '%s' "$url" |
      grep -qx "https://github\.com/${TS_BIN_REPO}/releases/download/[A-Za-z0-9._-]*/tailscale_[0-9][0-9.]*_${arch}\.tgz"; then
      reply false "invalid --url (a ${TS_BIN_REPO} release asset for ${arch} expected)"
      return 0
    fi
    if ! printf '%s' "$sum" | grep -qx '[0-9a-f]\{64\}'; then
      reply false "invalid --sha256"
      return 0
    fi
  else
    [ -x "$UPDATE_PREV" ] || { reply false "no previous version to go back to"; return 0; }
  fi
  rm -f "$UPDATE_PID" "$UPDATE_RC" "$UPDATE_LOG"
  if command -v setsid >/dev/null 2>&1; then
    setsid sh "$WEBUI_SH" _update_run "$sub" "$url" "$sum" </dev/null >/dev/null 2>&1 &
  else
    nohup sh "$WEBUI_SH" _update_run "$sub" "$url" "$sum" </dev/null >/dev/null 2>&1 &
  fi
  i=0
  while [ ! -s "$UPDATE_PID" ] && [ "$i" -lt 20 ]; do
    sleep 0.1
    i=$((i + 1))
  done
  reply true "started"
}

# fetch URL FILE: download over HTTPS. curl checks certificates; busybox wget does not, which is
# why the caller verifies a sha256 obtained over a checked connection.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --max-time 300 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -T 60 -O "$2" "$1"
  elif [ -n "$TS_BUSYBOX" ]; then
    "$TS_BUSYBOX" wget -q -T 60 -O "$2" "$1"
  else
    echo "no curl or wget on this device"
    return 1
  fi
}

# install_bin FILE: put FILE in place of the tailscaled binary (same filesystem, atomic rename).
install_bin() {
  cp -f "$1" "${TS_BIN}.new" || return 1
  chown 0:0 "${TS_BIN}.new" 2>/dev/null
  chmod 0755 "${TS_BIN}.new" || return 1
  chcon u:object_r:system_file:s0 "${TS_BIN}.new" 2>/dev/null
  mv -f "${TS_BIN}.new" "$TS_BIN"
}

# daemon_healthy VERSION: the daemon is up, answers the CLI, and runs VERSION.
daemon_healthy() {
  i=0
  while [ "$i" -lt 20 ]; do
    if [ -n "$(daemon_pid)" ] && tmo 4 tailscale status --json >/dev/null 2>&1 </dev/null; then
      [ "$(tmo 4 tailscale version 2>/dev/null </dev/null | head -n 1)" = "$1" ] && return 0
    fi
    sleep 1
    i=$((i + 1))
  done
  return 1
}

# Internal: runs detached. Steps go to update.log, the exit code to update.rc
# (0 done, 1 failed with nothing changed, 2 failed and rolled back, 3 failed and rollback failed).
cmd_update_run() {
  umask 077
  echo $$ >"$UPDATE_PID"
  leave_adbd_cgroup
  trap 'rm -f "${TS_BIN}.new"; rm -rf "$UPDATE_DIR/stage"' EXIT
  step() { echo "$*" >>"$UPDATE_LOG"; }
  finish() {
    step "$2"
    echo "$1" >"$UPDATE_RC"
    exit "$1"
  }
  mode=$1 url=$2 sum=$3
  mkdir -p "$UPDATE_DIR" || finish 1 "Can't create $UPDATE_DIR"
  rm -rf "$UPDATE_DIR/stage"
  mkdir -p "$UPDATE_DIR/stage"
  stage="$UPDATE_DIR/stage/tailscaled"

  if [ "$mode" = rollback ]; then
    cp -f "$UPDATE_PREV" "$stage" || finish 1 "Can't read the previous binary"
    want=$(bin_version "$UPDATE_PREV")
  else
    want=$(printf '%s' "$url" | sed -n 's/.*\/tailscale_\([0-9.]*\)_[a-z0-9]*\.tgz$/\1/p')
    step "Downloading tailscaled $want"
    tgz="$UPDATE_DIR/stage/release.tgz"
    out=$(fetch "$url" "$tgz" 2>&1) || finish 1 "Download failed${out:+: $(printf '%s' "$out" | tail -n 1)}"
    step "Checking the download"
    got=$(sha256sum "$tgz" 2>/dev/null | cut -d' ' -f1)
    [ "$got" = "$sum" ] || finish 1 "Checksum mismatch: the download isn't the file GitHub lists (got ${got:-nothing}). Nothing was changed."
    tar -xzf "$tgz" -C "$UPDATE_DIR/stage" tailscaled 2>/dev/null || finish 1 "The archive has no tailscaled in it"
    chmod 0755 "$stage"
  fi
  got=$(bin_version "$stage")
  [ "$got" = "$want" ] || finish 1 "The new binary doesn't run on this phone (reports '${got:-nothing}', expected $want). Nothing was changed."

  cur=$(bin_version "$TS_BIN")
  was_running=false
  [ -n "$(daemon_pid)" ] && was_running=true
  if [ "$mode" = apply ]; then
    mkdir -p "${UPDATE_PREV%/*}" && cp -f "$TS_BIN" "$UPDATE_PREV.new" && mv -f "$UPDATE_PREV.new" "$UPDATE_PREV" ||
      finish 1 "Can't keep a copy of the current binary"
  else
    mkdir -p "$UPDATE_DIR/stage/current" && cp -f "$TS_BIN" "$UPDATE_DIR/stage/current/tailscaled" || finish 1 "Can't keep a copy of the current binary"
  fi
  step "Installing $want (was ${cur:-unknown})"
  [ "$was_running" = true ] && sh "$DIR/tailscaled.service" stop >/dev/null 2>&1
  install_bin "$stage" || {
    [ "$was_running" = true ] && sh "$DIR/tailscaled.service" start >/dev/null 2>&1
    finish 1 "Couldn't replace the binary. Nothing was changed."
  }
  if [ "$was_running" = false ]; then
    [ "$mode" = rollback ] && mv -f "$UPDATE_DIR/stage/current/tailscaled" "$UPDATE_PREV"
    finish 0 "Installed tailscaled $want. The daemon was stopped and stays stopped."
  fi
  step "Restarting tailscaled"
  sh "$DIR/tailscaled.service" start >/dev/null 2>&1
  if daemon_healthy "$want"; then
    [ "$mode" = rollback ] && mv -f "$UPDATE_DIR/stage/current/tailscaled" "$UPDATE_PREV"
    finish 0 "Now running tailscaled $want."
  fi
  # the new binary didn't come up: put the old one back
  step "tailscaled $want didn't start; going back to ${cur:-the previous binary}"
  sh "$DIR/tailscaled.service" stop >/dev/null 2>&1
  if [ "$mode" = apply ]; then back="$UPDATE_PREV"; else back="$UPDATE_DIR/stage/current/tailscaled"; fi
  install_bin "$back" || finish 3 "Rollback failed: couldn't restore the binary. Reinstall the module."
  sh "$DIR/tailscaled.service" start >/dev/null 2>&1
  daemon_healthy "$cur" && finish 2 "tailscaled $want didn't start, so ${cur} is back and running."
  finish 3 "tailscaled $want didn't start, and ${cur} didn't come back up either. See Logs."
}

usage() {
  cat <<'EOF'
usage: webui.sh <command> [args]
  state                                   JSON  module/daemon/status/prefs/login snapshot
  daemon start|stop|restart               JSON
  autostart on|off                        JSON
  up | down | logout                      JSON
  set --flag=value...                     JSON  allow-listed tailscale set flags
  login [--login-server=URL] [--auth-key=KEY] [--hostname=NAME]   JSON
  ping <host> | netcheck                  text
  log daemon|service [lines]              text
  open <http(s)-url>                      JSON
  serve status                            JSON  {"ok","config":<tailscale serve status --json>}
  serve add --proto=P --port=N [--path=/x] --target=T     JSON
  serve remove --proto=P --port=N [--path=/x] | serve reset  JSON
  drive share <name> <path> | unshare <name> | rename <old> <new>  JSON
  adb status | on [--port=N] | off | revoke --id=ID                 JSON
  update status | apply --url=URL --sha256=HEX | rollback           JSON
See docs/webui-api.md.
EOF
}

# ---------------------------------------------------------------- dispatch

cmd=$1
[ $# -gt 0 ] && shift
case "$cmd" in
  state) cmd_state ;;
  daemon) cmd_daemon "$@" ;;
  autostart) cmd_autostart "$@" ;;
  up) cmd_up ;;
  down) run_ts 10 down ;;
  set) cmd_set "$@" ;;
  login) cmd_login "$@" ;;
  _login_run) cmd_login_run "$@" ;;
  logout)
    # forget the last login attempt so an old failure is not shown on the next sign-in
    rm -f "$LOGIN_RC"
    run_ts 10 logout
    ;;
  ping) cmd_ping "$@" ;;
  netcheck) cmd_netcheck ;;
  log) cmd_log "$@" ;;
  open) cmd_open "$@" ;;
  serve) cmd_serve "$@" ;;
  drive) cmd_drive "$@" ;;
  adb) cmd_adb "$@" ;;
  update) cmd_update "$@" ;;
  _update_run) cmd_update_run "$@" ;;
  help | -h | --help) usage ;;
  *)
    printf '{"ok":false,"output":%s}\n' "$(json_str "unknown command: $cmd")"
    exit 2
    ;;
esac
