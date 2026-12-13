#!/usr/bin/env bash
set -euo pipefail

# Ubuntu's signed distribution source supplies ffmpeg. Unrelated third-party
# repositories on hosted runners must not block media validation.
if ! command -v ffprobe >/dev/null 2>&1; then
  test -r /etc/apt/sources.list.d/ubuntu.sources
  apt_options=(-o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources -o Dir::Etc::sourceparts=-)
  sudo apt-get "${apt_options[@]}" update
  sudo apt-get "${apt_options[@]}" install -y --no-install-recommends ffmpeg
fi
ffprobe -version
