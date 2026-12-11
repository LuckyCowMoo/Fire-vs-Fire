#!/usr/bin/env bash
# Double-clickable macOS Finder installer for Fire vs Fire Native Host.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Clear quarantine flag on extracted folder so helper scripts run smoothly.
xattr -dr com.apple.quarantine "$SCRIPT_DIR" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/install APPLE FireVsFire-NativeHost.command" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/uninstall APPLE FireVsFire-NativeHost.command" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/install-macos.sh" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/uninstall-macos.sh" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/run_host.sh" 2>/dev/null || true

# Minimize the brief Terminal window and show the native macOS setup GUI.
osascript -e 'tell application "Terminal" to if (count of windows) > 0 then set miniaturized of front window to true' 2>/dev/null || true

STATUS=1
if command -v osascript >/dev/null 2>&1 && [ -f "$SCRIPT_DIR/native/install-gui-macos.js" ]; then
  /usr/bin/osascript -l JavaScript "$SCRIPT_DIR/native/install-gui-macos.js" "$SCRIPT_DIR/native/install-macos.sh" 2>/dev/null
  STATUS=$?
else
  echo "Starting Fire vs Fire Native Host Installer..."
  bash "$SCRIPT_DIR/native/install-macos.sh"
  STATUS=$?
  echo ""
  read -n 1 -s -r -p "Press any key to close this window..."
  echo ""
fi

exit $STATUS
