$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'This benchmark is CI-only.' }
if ($env:RUNNER_ARCH -ne 'X64') { throw "Expected x64 hosted runner, got $env:RUNNER_ARCH" }

$root = Join-Path $env:RUNNER_TEMP ('magnitude.' + [guid]::NewGuid().ToString('N'))

New-Item -ItemType Directory -Path $root | Out-Null
$shared = Join-Path $root 'shared'
$llamaDir = Join-Path $root 'llama'
New-Item -ItemType Directory -Path $shared,$llamaDir | Out-Null

function Fetch([string]$Url, [string]$Path, [string]$Sha256) {
  Invoke-WebRequest -Uri $Url -OutFile $Path -MaximumRedirection 5
  $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
  if ($actual -ne $Sha256) { throw "SHA-256 mismatch for $Path" }
}

$llamaArchive = Join-Path $root 'llama.zip'
$model = Join-Path $shared 'Qwen3.5-0.8B-Q4_K_M.gguf'
Fetch 'https://github.com/ggml-org/llama.cpp/releases/download/b12818/llama-b12818-bin-win-cpu-x64.zip' $llamaArchive 'cc1e850be7b46be0e1e425c7c6df7eb2608970748862fd120611a1cd263e9d94'
Fetch 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf' $model 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517'
Expand-Archive -LiteralPath $llamaArchive -DestinationPath $llamaDir -Force
$server = Get-ChildItem -LiteralPath $llamaDir -Recurse -File -Filter 'llama-server.exe' | Select-Object -First 1
if (-not $server) { throw 'Pinned llama archive did not contain llama-server.exe' }
node scripts/benchmark-magnitude.cjs $server.DirectoryName $model 'cpu' (Join-Path $env:RUNNER_TEMP 'magnitude-windows.json')
if ($LASTEXITCODE -ne 0) { throw 'Native inference benchmark failed.' }
