#!/usr/bin/env bash
# Removes Fire vs Fire Native Messaging manifests and launcher shim on macOS.
set -euo pipefail

HOST_NAME="com.aidetector.classifier"
SHIM_DIR="$HOME/Library/Application Support/FireVsFire"
SHIM_PATH="$SHIM_DIR/run_host.sh"

# Stop any running native host processes.
pkill -f "echo_host_V2.py" 2>/dev/null || true

TARGETS=(
  "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/Microsoft Edge/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/Chromium/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/Vivaldi/NativeMessagingHosts/${HOST_NAME}.json"
  "$HOME/Library/Application Support/Arc/User Data/NativeMessagingHosts/${HOST_NAME}.json"
)

for target in "${TARGETS[@]}"; do
  if [ -e "$target" ]; then
    rm -f "$target"
    echo "Removed: $target"
  else
    echo "Not found: $target"
  fi
done

if [ -e "$SHIM_PATH" ]; then
  rm -f "$SHIM_PATH"
  echo "Removed launcher shim: $SHIM_PATH"
fi

rmdir "$SHIM_DIR" 2>/dev/null || true
echo "Done."
