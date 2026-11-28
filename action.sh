#!/system/bin/sh
# Magisk / KernelSU / APatch "Action" button.
# Opens this module's WebUI in WebUI X Portable (or MMRL) when installed, otherwise prints a
# short tailscaled status.
#
# Launch intents (checked against MMRLApp sources):
# - WebUI X Portable: com.dergoogler.mmrl.wx/.ui.webui.activity.NewProcessWebUIActivity with the
#   string extra MODULE_ID (WebUI-X-Portable app/src/main/AndroidManifest.xml and
#   ui/webui/activity/BaseWebUIActivity.kt).
# - MMRL: the intent documented in MMRL docs/WEBUI/README.md
#   (com.dergoogler.mmrl/.ui.activity.webui.WebUIActivity, extra MOD_ID). Current MMRL sources
#   hand WebUIs to WebUI X instead, so failure is detected and we fall through.
MODID="magisk-tailscaled"
TS_DIR="/data/adb/tailscale"

# shellcheck source=tailscale/settings.sh
[ -f "$TS_DIR/settings.sh" ] && . "$TS_DIR/settings.sh"
set +e

# launch PACKAGE COMPONENT EXTRA_KEY LABEL
launch() {
  pm path "$1" >/dev/null 2>&1 || return 1
  out=$(am start -n "$2" -e "$3" "$MODID" 2>&1)
  case "$out" in
    *Error* | *Exception* | *"does not exist"*) return 1 ;;
  esac
  echo "- Opened the Tailscale WebUI in $4"
  return 0
}

launch com.dergoogler.mmrl.wx com.dergoogler.mmrl.wx/.ui.webui.activity.NewProcessWebUIActivity MODULE_ID "WebUI X" && exit 0
launch com.dergoogler.mmrl com.dergoogler.mmrl/.ui.activity.webui.WebUIActivity MOD_ID "MMRL" && exit 0

# Status fallback
pid=""
if [ -n "${TS_DAEMON_CMD:-}" ]; then
  pid=$(pgrep -f "^${TS_DAEMON_CMD}" 2>/dev/null | head -n 1)
fi
if [ -n "$pid" ]; then
  echo "- tailscaled: running (PID $pid)"
  st=$(timeout 5 tailscale status --json 2>/dev/null)
  backend=$(printf '%s\n' "$st" | sed -n 's/^  "BackendState": "\([^"]*\)".*/\1/p' | head -n 1)
  echo "- Backend state: ${backend:-unknown}"
  ip4=$(timeout 5 tailscale ip -4 2>/dev/null | head -n 1)
  echo "- Tailscale IPv4: ${ip4:-none}"
  [ "$backend" = NeedsLogin ] && echo "- Not logged in: run 'su -c tailscale login' or use the WebUI."
else
  echo "- tailscaled: not running"
  echo "- Start it with: su -c tailscaled.service start"
fi
if [ -f "$TS_DIR/autostart.disabled" ]; then
  echo "- Start on boot: off"
else
  echo "- Start on boot: on"
fi
echo ""
echo "WebUI: open it from the module list in KernelSU / APatch,"
echo "or install WebUI X Portable (com.dergoogler.mmrl.wx) or MMRL"
echo "and press this Action button again."
exit 0
