#!/system/bin/sh
# turn off wireless ADB (and its firewall) before its script is deleted
if [ -f /data/adb/tailscale/adb-tailnet.port ]; then
    sh /data/adb/tailscale/scripts/adb-tailnet off >/dev/null 2>&1
fi
rm -rf /data/adb/tailscale
SERVICE_DIR="/data/adb/service.d"
if [ -f "$SERVICE_DIR/tailscaled_service.sh" ]; then
    rm -f "$SERVICE_DIR/tailscaled_service.sh"
fi