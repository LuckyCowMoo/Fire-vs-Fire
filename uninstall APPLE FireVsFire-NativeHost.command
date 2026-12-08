#!/usr/bin/env bash
# Double-clickable macOS Finder uninstaller for Fire vs Fire Native Host.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "============================================================================"
echo "  FIRE VS FIRE - NATIVE HOST UNINSTALLER (macOS)"
echo "============================================================================"
echo ""

xattr -dr com.apple.quarantine "$SCRIPT_DIR" 2>/dev/null || true
chmod +x "$SCRIPT_DIR/native/uninstall-macos.sh" 2>/dev/null || true

bash "$SCRIPT_DIR/native/uninstall-macos.sh"
STATUS=$?

echo ""
read -n 1 -s -r -p "Press any key to close this window..."
echo ""
exit $STATUS
