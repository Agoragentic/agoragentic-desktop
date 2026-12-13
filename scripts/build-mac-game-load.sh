#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "$1" in
  arm64) cpu=arm64 ;;
  x64) cpu=x86_64 ;;
  *) echo "Unsupported macOS architecture" >&2; exit 1 ;;
esac
mkdir -p "$2"
xcrun swiftc -O -target "$cpu-apple-macos13.0" native/mac-game-load/{GameLoad,main}.swift -o "$2/agoragentic-game-load"
