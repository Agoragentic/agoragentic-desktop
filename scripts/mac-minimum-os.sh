#!/usr/bin/env bash
# Read the minimum macOS version from one Mach-O file without allowing an early
# downstream reader to SIGPIPE otool under pipefail.

mac_minimum_os_for_binary() {
  local binary="$1" dump status diagnostic
  if dump="$(otool -m -l "$binary" 2>&1)"; then
    :
  else
    status=$?
    diagnostic="$(printf '%s' "$dump" | tr '\r\n' '  ' | cut -c1-4096)"
    echo "Could not inspect Mach-O load commands for $(basename "$binary") (otool exit $status): $diagnostic" >&2
    return "$status"
  fi
  printf '%s\n' "$dump" | awk '
    /LC_BUILD_VERSION/ { in_build=1; next }
    in_build && /minos/ {
      split($2, version, ".")
      major=version[1]+0; minor=version[2]+0; patch=version[3]+0
      score=(major*1000000)+(minor*1000)+patch
      if (!found || score > best_score) { best=$2; best_score=score }
      found=1; in_build=0
    }
    END { if (found) print best }
  '
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  [[ $# -eq 1 ]] || { echo "Usage: $0 MACH-O-BINARY" >&2; exit 2; }
  mac_minimum_os_for_binary "$1"
fi
