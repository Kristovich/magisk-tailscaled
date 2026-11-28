#!/usr/bin/env bash
# Install the working tree of this repo onto a rooted Android *emulator* the way customize.sh
# would (no zip, no volume-key prompts), then (re)start tailscaled via tailscaled.service.
#
# Usage: dev/provision-emulator.sh [-s SERIAL] [-b TAILSCALED_BINARY] [--daemon-cmd CMD]
#                                  [--boot] [--no-start]
#   -s SERIAL          adb serial (env EMU_SERIAL, default emulator-5554). Must be emulator-N.
#   -b BINARY          tailscaled binary for the emulator ABI (env TS_BINARY).
#   --daemon-cmd CMD   override TS_DAEMON_CMD in the *device* copy of settings.sh only
#                      (env EMU_TS_DAEMON_CMD), e.g. "tailscaled -no-logs-no-support -tun=userspace-networking".
#   --boot             start through start.sh (the boot path: honours autostart.disabled and the
#                      module disable file, starts the inotify watcher) instead of a restart.
#   --no-start         only install files.
#
# Idempotent: re-running replaces scripts/module files, keeps tailscaled.state, autostart.disabled,
# ssh/ and certs/, and only re-pushes the binary when its sha256 changed. Nothing touches /system.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERIAL="${EMU_SERIAL:-emulator-5554}"
BINARY="${TS_BINARY:-/tmp/claude-1000/-home-kris-gitclone-android-tailscale/e6153a28-9b82-4b84-800a-ba47df89e1fc/scratchpad/tailscaled-amd64}"
DAEMON_CMD="${EMU_TS_DAEMON_CMD:-}"
MODE=restart

while [ $# -gt 0 ]; do
  case "$1" in
    -s) SERIAL="$2"; shift 2 ;;
    -b) BINARY="$2"; shift 2 ;;
    --daemon-cmd) DAEMON_CMD="$2"; shift 2 ;;
    --boot) MODE=boot; shift ;;
    --no-start) MODE=none; shift ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if ! [[ "$SERIAL" =~ ^emulator-[0-9]+$ ]]; then
  echo "refusing: serial '$SERIAL' is not an emulator (must match ^emulator-[0-9]+\$)" >&2
  exit 1
fi
[ -f "$BINARY" ] || { echo "binary not found: $BINARY" >&2; exit 1; }
if [ -n "$DAEMON_CMD" ] && ! [[ "$DAEMON_CMD" =~ ^tailscaled([[:space:]][-A-Za-z0-9=._/:[:space:]]*)?$ ]]; then
  echo "refusing: --daemon-cmd must start with 'tailscaled' and contain only flag characters" >&2
  exit 1
fi

ADB=(adb -s "$SERIAL")
sh_dev() { "${ADB[@]}" shell "$@"; }

[ "$("${ADB[@]}" get-state 2>/dev/null)" = device ] || { echo "$SERIAL is not online" >&2; exit 1; }
[ "$(sh_dev id -u | tr -d '\r')" = 0 ] || { echo "adbd on $SERIAL is not root (run: adb -s $SERIAL root)" >&2; exit 1; }

TS_DIR=/data/adb/tailscale
MOD_DIR=/data/adb/modules/magisk-tailscaled
STAGE=/data/local/tmp/magisk-tailscaled-provision

echo "== staging files on $SERIAL"
sh_dev "rm -rf $STAGE && mkdir -p $STAGE/module"
"${ADB[@]}" push -q "$REPO_DIR/tailscale/scripts" "$STAGE/scripts" >/dev/null
"${ADB[@]}" push -q "$REPO_DIR/tailscale/settings.sh" "$STAGE/settings.sh" >/dev/null
for f in module.prop action.sh service.sh uninstall.sh; do
  [ -f "$REPO_DIR/$f" ] && "${ADB[@]}" push -q "$REPO_DIR/$f" "$STAGE/module/$f" >/dev/null
done
if [ -d "$REPO_DIR/webroot" ]; then
  "${ADB[@]}" push -q "$REPO_DIR/webroot" "$STAGE/module/webroot" >/dev/null
  echo "   webroot/ staged"
else
  echo "   (no webroot/ in repo, skipped)"
fi

local_sum="$(sha256sum "$BINARY" | cut -d' ' -f1)"
remote_sum="$(sh_dev "sha256sum $TS_DIR/bin/tailscaled 2>/dev/null | cut -d' ' -f1" | tr -d '\r')"
if [ "$local_sum" != "$remote_sum" ]; then
  echo "== pushing tailscaled binary ($(du -h "$BINARY" | cut -f1))"
  "${ADB[@]}" push -q "$BINARY" "$STAGE/tailscaled" >/dev/null
  NEW_BIN=1
else
  echo "== tailscaled binary unchanged ($local_sum)"
  NEW_BIN=0
fi

echo "== installing into $TS_DIR and $MOD_DIR"
sh_dev "set -e
mkdir -p $TS_DIR/bin $TS_DIR/scripts $TS_DIR/run $MOD_DIR/system/bin
rm -rf $TS_DIR/scripts/*
cp -f $STAGE/scripts/* $TS_DIR/scripts/
cp -f $STAGE/settings.sh $TS_DIR/settings.sh
if [ $NEW_BIN = 1 ]; then
  # rename into place so a running daemon's binary is not overwritten in place
  cp -f $STAGE/tailscaled $TS_DIR/bin/.tailscaled.new && mv -f $TS_DIR/bin/.tailscaled.new $TS_DIR/bin/tailscaled
fi
ln -sf $TS_DIR/bin/tailscaled $TS_DIR/bin/tailscale
rm -rf $MOD_DIR/webroot
for f in $STAGE/module/*; do [ -e \"\$f\" ] && cp -rf \"\$f\" $MOD_DIR/; done
ln -sf $TS_DIR/bin/tailscaled $MOD_DIR/system/bin/tailscaled
ln -sf $TS_DIR/bin/tailscale $MOD_DIR/system/bin/tailscale
ln -sf $TS_DIR/scripts/tailscaled.service $MOD_DIR/system/bin/tailscaled.service
chown -R 0:0 $TS_DIR/bin $TS_DIR/scripts $TS_DIR/settings.sh $MOD_DIR
chmod 0755 $TS_DIR/bin/tailscaled $TS_DIR/scripts/*
chmod 0644 $TS_DIR/settings.sh $MOD_DIR/module.prop
[ -f $MOD_DIR/action.sh ] && chmod 0755 $MOD_DIR/action.sh
[ -d $MOD_DIR/webroot ] && { find $MOD_DIR/webroot -type d -exec chmod 0755 {} +; find $MOD_DIR/webroot -type f -exec chmod 0644 {} +; }
chcon -R u:object_r:system_file:s0 $TS_DIR/bin $TS_DIR/scripts 2>/dev/null || true
rm -rf $STAGE
"

if [ -n "$DAEMON_CMD" ]; then
  echo "== EMULATOR-ONLY override: TS_DAEMON_CMD=\"$DAEMON_CMD\" in $TS_DIR/settings.sh"
  sh_dev "sed -i 's|^export TS_DAEMON_CMD=.*|export TS_DAEMON_CMD=\"$DAEMON_CMD\" # EMULATOR-ONLY override (dev/provision-emulator.sh)|' $TS_DIR/settings.sh"
fi

case "$MODE" in
  restart)
    echo "== tailscaled.service restart"
    sh_dev "sh $TS_DIR/scripts/tailscaled.service restart; tail -n 6 $TS_DIR/run/runs.log"
    ;;
  boot)
    echo "== start.sh (boot path)"
    sh_dev "sh $TS_DIR/scripts/start.sh; tail -n 6 $TS_DIR/run/runs.log"
    ;;
  none) echo "== not starting (--no-start)" ;;
esac
echo "== done"
