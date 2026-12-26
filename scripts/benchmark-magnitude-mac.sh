#!/bin/bash
# Dedicated, disposable Apple Silicon runner. No Desktop profile or signing environment.
set -euo pipefail
[[ $(uname -s) == Darwin && $(uname -m) == arm64 && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
root=$(mktemp -d "$RUNNER_TEMP/magnitude.XXXXXXXX")
export HOME="$root/home"
model="$root/shared/Qwen3.5-0.8B-Q4_K_M.gguf"
mkdir -p "$root/shared" "$root/llama"
fetch() {
  curl -fsSL --retry 3 --max-time 240 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | shasum -a 256 -c -
}
fetch 'https://github.com/ggml-org/llama.cpp/releases/download/b12818/llama-b12818-bin-macos-arm64.tar.gz' "$root/llama.tgz" b05fc72e0ed39d343f7e955d3fc67087ea56e161dc0cfb462f5f0163af372234
fetch 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf' "$model" bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517
tar -xzf "$root/llama.tgz" -C "$root/llama"
server=$(find "$root/llama" -name llama-server -type f -print -quit)
[[ -x "$server" ]]
backend=cpu
if "$server" --list-devices 2>&1 | grep -qiE '^ *Metal[0-9]*:'; then backend=metal; fi
echo "Desktop backend: $backend"
node scripts/benchmark-magnitude.cjs "$(dirname "$server")" "$model" "$backend" "$RUNNER_TEMP/magnitude-mac.json"
