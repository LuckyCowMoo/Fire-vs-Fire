#!/usr/bin/env bash
# Double-clickable macOS Finder installer for Fire vs Fire Native Host.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================================================"
echo "  FIRE VS FIRE - LOCAL AI NATIVE HOST INSTALLER (macOS)"
echo "  Hardware-Accelerated Local Inference Bridge"
echo "============================================================================"
echo ""

# Clear quarantine flag on extracted folder so helper scripts run smoothly.
xattr -dr com.apple.quarantine "$SCRIPT_DIR" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/install APPLE FireVsFire-NativeHost.command" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/uninstall APPLE FireVsFire-NativeHost.command" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/install-macos.sh" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/uninstall-macos.sh" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/run_host.sh" 2>/dev/null || true

bash "$SCRIPT_DIR/native/install-macos.sh"
STATUS=$?

echo ""
if [ $STATUS -eq 0 ]; then
  echo "============================================================================"
  echo "  [SUCCESS] Fire vs Fire Native Host is installed and registered!"
  echo "  You can now return to your browser onboarding tab."
  echo "============================================================================"
else
  echo "============================================================================"
  echo "  [ERROR] Setup encountered an issue (exit code $STATUS)."
  echo "  Review the messages above for details."
  echo "============================================================================"
fi
echo ""
read -n 1 -s -r -p "Press any key to close this window..."
echo ""
exit $STATUS
