#!/bin/bash
# Dedicated, disposable Apple Silicon runner. No Desktop profile or signing environment.
set -euo pipefail
[[ $(uname -s) == Darwin && $(uname -m) == arm64 && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
root=$(mktemp -d "$RUNNER_TEMP/magnitude.XXXXXXXX")
export HOME="$root/home"
cli="$HOME/.magnitude/cli"
bin="$cli/0.3.29/magnitude"
model="$root/shared/Qwen3.5-0.8B-Q4_K_M.gguf"
mkdir -p "$cli/0.3.29" "$root/shared" "$root/llama"
fetch() {
  curl -fsSL --retry 3 --max-time 240 "$1" -o "$2"
  printf '%s  %s\n' "$3" "$2" | shasum -a 256 -c -
}
fetch 'https://github.com/magnitudedev/magnitude/releases/download/%40magnitudedev/cli%400.3.29/magnitude-cli-only-darwin-arm64.tar.gz' "$root/cli.tgz" 01e4b0ccdb084f6811437b2d4cd151afa7d5607910fcd81e2a9f3c03e1628a3b
fetch 'https://github.com/ggml-org/llama.cpp/releases/download/b12818/llama-b12818-bin-macos-arm64.tar.gz' "$root/llama.tgz" b05fc72e0ed39d343f7e955d3fc67087ea56e161dc0cfb462f5f0163af372234
fetch 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf' "$model" bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517
tar -xzf "$root/cli.tgz" -C "$cli/0.3.29"
tar -xzf "$root/llama.tgz" -C "$root/llama"
ln -s 0.3.29 "$cli/current"
[[ $("$bin" --version) == 0.3.29 ]]
printf '{"pinnedVersion":"0.3.29","autoDownloadUpdates":false,"modelsDirectory":"%s/models"}\n' "$root" > "$HOME/.magnitude/config.json"
server=$(find "$root/llama" -name llama-server -type f -print -quit)
[[ -x "$server" ]]
backend=cpu
if "$server" --list-devices 2>&1 | grep -qiE '^ *Metal[0-9]*:'; then backend=metal; fi
echo "Desktop backend: $backend"
"$bin" serve > "$root/service.log" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" || true
}
trap cleanup EXIT
for ((i=0; i<180; i++)); do
  if curl -fs --max-time 2 http://127.0.0.1:10100/inference/v1/models >/dev/null; then break; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
if ! curl -fs --max-time 2 http://127.0.0.1:10100/inference/v1/models >/dev/null; then
  tail -n 15 "$root/service.log"
  exit 1
fi
"$bin" models folders add "$root/shared" --json > "$root/import.json"
node scripts/benchmark-magnitude.cjs "$(dirname "$server")" "$model" "$backend" "$RUNNER_TEMP/magnitude-mac.json"
