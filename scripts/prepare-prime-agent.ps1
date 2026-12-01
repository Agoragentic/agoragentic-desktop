param([string]$AppRoot = (Split-Path -Parent $PSScriptRoot), [string]$OutputRoot = '')
$ErrorActionPreference = 'Stop'
$crate = Join-Path $AppRoot 'prime-agent-loop'
if (!$OutputRoot) { $OutputRoot = Join-Path $AppRoot 'vendor' }
$vendor = Join-Path $OutputRoot 'prime-agent'
$env:CARGO_HOME = Join-Path $AppRoot '.build-cache/cargo'
$env:CARGO_TARGET_DIR = Join-Path $crate 'target'
New-Item -ItemType Directory -Force $vendor,$env:CARGO_HOME | Out-Null
cargo build --locked --manifest-path (Join-Path $crate 'Cargo.toml') --release
if ($LASTEXITCODE -ne 0) { throw 'Prime Agent build failed.' }
Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/agoragentic-pa-runner.exe') -Destination $vendor -Force
Copy-Item -LiteralPath (Join-Path $AppRoot 'prime-sidecar/LICENSE') -Destination (Join-Path $vendor 'MIT-PRIME-AGENT.txt') -Force
