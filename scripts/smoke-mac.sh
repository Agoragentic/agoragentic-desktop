#!/usr/bin/env bash
# Mount a produced DMG and run the same observed renderer smoke contract used by
# the unpacked build. This is intentionally a real mounted-app check: it catches
# missing resources, broken asar paths, and signing/layout mistakes that a
# --prepackaged directory smoke cannot see.
set -euo pipefail

[ "$(uname -s)" = "Darwin" ] || { echo "Run the macOS DMG smoke on a Mac." >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DMG="${1:-}"
EXPECTED_ARCH="${2:-arm64}"
[ -n "$DMG" ] || { echo "Usage: bash scripts/smoke-mac.sh release/Agoragentic-Desktop-<version>-macos-<arch>.dmg [arm64|x64]" >&2; exit 2; }
[[ "$EXPECTED_ARCH" == arm64 || "$EXPECTED_ARCH" == x64 ]] || { echo "Unknown expected architecture: $EXPECTED_ARCH" >&2; exit 2; }
[ -f "$DMG" ] || { echo "DMG not found: $DMG" >&2; exit 2; }
for tool in hdiutil file find node; do
  command -v "$tool" >/dev/null || { echo "Missing required tool: $tool" >&2; exit 1; }
done

PRODUCT="$(node -p 'require("./package.json").build.productName')"
MOUNT="$(mktemp -d "${TMPDIR:-/tmp}/agoragentic-dmg.XXXXXX")"
cleanup() {
  hdiutil detach "$MOUNT" -force >/dev/null 2>&1 || true
  rm -rf "$MOUNT"
}
trap cleanup EXIT INT TERM

hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT" "$DMG" >/dev/null
APP="$MOUNT/$PRODUCT.app"
[ -d "$APP" ] || { echo "Mounted DMG does not contain $PRODUCT.app" >&2; exit 1; }
EXEC="$APP/Contents/MacOS/$PRODUCT"
[ -x "$EXEC" ] || { echo "Mounted app executable is missing: $EXEC" >&2; exit 1; }
codesign --verify --deep --strict "$APP" || { echo "Mounted app failed its code-signature verification." >&2; exit 1; }

# The artifact must not accidentally contain a host-only binary for the requested architecture.
ARCHES="$(file -b "$EXEC")"
echo "Mounted executable: $ARCHES"
if [ "$EXPECTED_ARCH" = arm64 ]; then
  echo "$ARCHES" | grep -Eq 'arm64|Apple Silicon' || { echo "Mounted app is not arm64: $ARCHES" >&2; exit 1; }
else
  echo "$ARCHES" | grep -Eq 'x86_64|Intel' || { echo "Mounted app is not x86_64: $ARCHES" >&2; exit 1; }
fi

echo "Running renderer readiness and first-run contract from the mounted app..."
cd "$ROOT"
node scripts/smoke-personal-agent.cjs "$EXEC"
echo "DMG smoke passed: mounted app launched and renderer contract completed."
