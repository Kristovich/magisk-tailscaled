#!/system/bin/sh
set -e

# Custom settings

# Set Magisk Tailscale module variables
TS_MOD_DIR="/data/adb/modules/magisk-tailscaled" # Bad code, if magisk in the future change the path location, need to change this.
export TS_MOD_PROP="${TS_MOD_DIR}/module.prop"

# Set tailscale directory variables
TS_DIR="/data/adb/tailscale"

# Start-on-boot flag: when this file exists, start.sh does not start tailscaled at boot.
export TS_AUTOSTART_DISABLED_FILE="${TS_DIR}/autostart.disabled"

# Set path environment for busybox & other.
export PATH="${TS_DIR}/bin:${TS_DIR}/scripts:/data/adb/magisk:/data/adb/ksu/bin:/data/adb/ap/bin:$PATH:/system/bin:${TS_MOD_DIR}/system/bin"
export HOME="/data/adb/tailscale/" # Because tailscaled will write log to $HOME

# Set tailscaled & tailscale configuration
export TS_DAEMON_CMD="tailscaled -no-logs-no-support"

# Set tailscaled directory variables
export TS_RUN_DIR="${TS_DIR}/run"

# Set tailscaled log variables
export TS_LOG_FILE="${TS_RUN_DIR}/tailscaled.log"
export TS_RUN_LOG_FILE="${TS_RUN_DIR}/runs.log"
[ -d "${TS_RUN_DIR}" ] || mkdir -p "${TS_RUN_DIR}" 2>/dev/null || true

# Locate busybox (Magisk / KernelSU / APatch / PATH). Empty when there is none, in which case
# the system (toybox) commands are used instead.
TS_BUSYBOX=""
for _ts_bb in /data/adb/magisk/busybox /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox; do
  if [ -x "${_ts_bb}" ]; then
    TS_BUSYBOX="${_ts_bb}"
    break
  fi
done
if [ -z "${TS_BUSYBOX}" ] && command -v busybox >/dev/null 2>&1; then
  TS_BUSYBOX="$(command -v busybox)"
fi
unset _ts_bb
export TS_BUSYBOX

# bb <applet> [args...]: run a busybox applet when busybox exists, otherwise the system command
# of the same name. Callers must only use options that busybox and toybox both understand.
bb() {
  if [ -n "${TS_BUSYBOX}" ]; then
    "${TS_BUSYBOX}" "$@"
  else
    "$@"
  fi
}

# has_cmd <applet>: true when `bb <applet>` can run.
has_cmd() {
  if [ -n "${TS_BUSYBOX}" ] && "${TS_BUSYBOX}" --list 2>/dev/null | grep -qx "$1"; then
    return 0
  fi
  command -v "$1" >/dev/null 2>&1
}

# leave_adbd_cgroup: move this shell to the root cgroup when it runs inside adbd's (an adb shell,
# local or wireless). init kills adbd's whole cgroup whenever adbd restarts (toggling wireless or
# USB debugging), which would take anything started from that shell down with it.
leave_adbd_cgroup() {
  _adbd=$(pidof adbd 2>/dev/null) || return 0
  [ -n "${_adbd}" ] || return 0
  grep -q "/pid_${_adbd}\$" "/proc/$$/cgroup" 2>/dev/null || return 0
  for _cg in /sys/fs/cgroup/cgroup.procs /acct/cgroup.procs; do
    [ -w "${_cg}" ] && echo $$ >"${_cg}" 2>/dev/null && return 0
  done
  return 0
}

# Take the current time
CURRENT_TIME=$(date +"%I:%M %P")

# Coloring, only when stdout is a terminal (WebUI / log files must never get ANSI codes).
if [ -t 1 ]; then
  normal="\033[0m"
  orange="\033[1;38;5;208m"
  red="\033[1;31m"
  green="\033[1;32m"
  yellow="\033[1;33m"
  blue="\033[1;34m"
else
  normal=""
  orange=""
  red=""
  green=""
  yellow=""
  blue=""
fi

# Logs function
log() {
  # Selects the text color according to the parameters
  case $1 in
  Info) color="${blue}" ;;
  Success) color="${green}" ;;
  Error) color="${red}" ;;
  Warning) color="${yellow}" ;;
  Debug) color="${orange}" ;;
  *) color="${normal}" ;;
  esac
  # Add messages to time and parameters
  message="${CURRENT_TIME} [$1]: $2"
  if [ -t 1 ]; then
    # Prints messages to the console
    echo "${color}${message}${normal}"
  fi
  # Always append to the service log file
  echo "${message}" >>"${TS_RUN_LOG_FILE}" 2>/dev/null || true
}

[ -n "${DEBUG:-}" ] && set -u && set -x && PS4='+ ${0##*/}:${LINENO}: ' || true
