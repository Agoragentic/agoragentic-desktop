param([string]$AppRoot = (Split-Path -Parent $PSScriptRoot), [string]$OutputRoot = '')
$ErrorActionPreference = 'Stop'
$sidecar = Join-Path $AppRoot 'prime-sidecar'
if (!$OutputRoot) { $OutputRoot = Join-Path $AppRoot 'vendor' }
$vendor = Join-Path $OutputRoot 'prime'
$env:CARGO_HOME = Join-Path $AppRoot '.build-cache/cargo'
$env:CARGO_TARGET_DIR = Join-Path $AppRoot '.build-cache/prime-goal-target'
New-Item -ItemType Directory -Force $vendor,$env:CARGO_HOME | Out-Null
cargo build --locked --release --manifest-path (Join-Path $sidecar 'Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw 'Prime goal controller build failed.' }
Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/agoragentic-prime-sidecar.exe') -Destination $vendor -Force
Copy-Item -LiteralPath (Join-Path $sidecar 'LICENSE') -Destination $vendor -Force
