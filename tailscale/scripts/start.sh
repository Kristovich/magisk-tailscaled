#!/system/bin/sh
DIR=$(dirname "$(realpath "$0")")
# shellcheck source=../settings.sh
. "$DIR"/../settings.sh

daemon_running() {
  bb pgrep -f "^${TS_DAEMON_CMD}" >/dev/null 2>&1
}

case "$1" in
    postinstall)
      rm -rf "$TS_RUN_DIR" && mkdir -p "$TS_RUN_DIR"
      # Restart a running daemon so it picks up the new binary. A stopped daemon is only
      # started when start-on-boot is enabled.
      if [ -f "${TS_AUTOSTART_DISABLED_FILE}" ] && ! daemon_running; then
        log Info "Start on boot is disabled (${TS_AUTOSTART_DISABLED_FILE}), not starting tailscaled."
      else
        tailscaled.service restart >> "/dev/null" 2>&1 &
      fi
      exit 0
    ;;
esac
start_service() {
  if [ -f "${TS_MOD_DIR}/disable" ]; then
    log Info "Module is disabled, not starting tailscaled."
  elif [ -f "${TS_AUTOSTART_DISABLED_FILE}" ]; then
    log Info "Start on boot is disabled (${TS_AUTOSTART_DISABLED_FILE}), not starting tailscaled."
  else
    tailscaled.service start >> "/dev/null" 2>&1 || log Warning "tailscaled.service start failed."
  fi
}
start_inotifyd() {
  # Stop a previous watcher (busybox runs it as "busybox inotifyd ...", toybox as "inotifyd ...").
  bb pkill -f "inotifyd tailscaled.inotify" >/dev/null 2>&1 || true
  if [ -n "${TS_BUSYBOX}" ]; then
    inotifyd_cmd="${TS_BUSYBOX} inotifyd"
  elif command -v inotifyd >/dev/null 2>&1; then
    inotifyd_cmd="inotifyd"
  else
    log Warning "inotifyd not found, the module enable/disable toggle will not start/stop tailscaled until reboot."
    return 0
  fi
  if [ ! -d "${TS_MOD_DIR}" ]; then
    log Warning "${TS_MOD_DIR} not found, not starting the inotify watcher."
    return 0
  fi
  log Info "Starting tailscaled inotify service"
  # shellcheck disable=SC2086
  nohup $inotifyd_cmd "tailscaled.inotify" "${TS_MOD_DIR}" >> "/dev/null" 2>&1 < /dev/null &
}

: > "${TS_RUN_LOG_FILE}" 2>/dev/null || true # a fresh service log on every boot
rm -f "${TS_RUN_DIR}/login.pid" "${TS_RUN_DIR}/login.rc" 2>/dev/null # a login never survives a reboot
# shellcheck disable=SC2016 # awk program, not shell
module_version=$(bb awk -F'=' '!/^ *#/ && /^version=/ { print $2 }' "$TS_MOD_PROP" 2>/dev/null || true)
log Info "Magisk Tailscaled version : ${module_version}."
start_service
# Wireless ADB over the tailnet, when it was on: firewall first, then adbd (see adb-tailnet).
if [ -f "${TS_DIR}/adb-tailnet.port" ]; then
  sh "$DIR/adb-tailnet" boot >>"${TS_RUN_LOG_FILE}" 2>&1 && log Info "Wireless ADB on the tailnet: on" ||
    log Warning "Wireless ADB on the tailnet failed to start, left off."
fi
start_inotifyd
exit 0
