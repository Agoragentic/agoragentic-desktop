$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Split-Path $PSScriptRoot)).Path
$cache = Join-Path $root '.build-cache'
$env:ELECTRON_BUILDER_CACHE = Join-Path $cache 'electron-builder'
$env:ELECTRON_BUILDER_TEMP = Join-Path $cache 'temp'
$env:TEMP = $env:ELECTRON_BUILDER_TEMP
$env:TMP = $env:TEMP
$env:ELECTRON_CACHE = Join-Path $cache 'electron'
$env:npm_config_cache = Join-Path $cache 'npm'
$buildId = [Guid]::NewGuid().ToString('N')
$buildRoot = Join-Path $cache "packages/$buildId"
$stage = Join-Path $buildRoot 'project'
$out = Join-Path $buildRoot 'output'
New-Item -ItemType Directory -Force $stage,$out,$env:TEMP | Out-Null
function Copy-Tree($from,$to) {
  & robocopy.exe $from $to /E /XJ /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /MT:16 | Out-Null
  if($LASTEXITCODE -ge 8) { throw "Could not snapshot $from" }
}
Push-Location $root
try {
  & node (Join-Path $PSScriptRoot 'generate-capability-inventory.cjs') --check
  if($LASTEXITCODE -ne 0){throw 'Capability inventory must match the sources before packaging.'}
  & node (Join-Path $PSScriptRoot 'generate-avatar-loops-manifest.cjs') --check
  if($LASTEXITCODE -ne 0){throw 'Avatar media must match its generated manifest before packaging.'}
  & (Join-Path $PSScriptRoot 'prepare-engine.ps1')
  & (Join-Path $PSScriptRoot 'prepare-github-cli.ps1')
  & (Join-Path $PSScriptRoot 'prepare-voice.ps1')
  foreach($name in @('src','ui','docs','build','licenses','vendor','node_modules')) {
    Copy-Tree (Join-Path $root $name) (Join-Path $stage $name)
  }
  & (Join-Path $PSScriptRoot 'prepare-prime-goals.ps1') -OutputRoot (Join-Path $stage 'vendor')
  & (Join-Path $PSScriptRoot 'prepare-prime-agent.ps1') -OutputRoot (Join-Path $stage 'vendor')
  foreach($name in @('package.json','package-lock.json','README.md','LICENSE','NOTICE','THIRD-PARTY-NOTICES.txt')) {
    Copy-Item -LiteralPath (Join-Path $root $name) -Destination $stage
  }
  $builder = Join-Path $stage 'node_modules/electron-builder/cli.js'
  Write-Output "Building from fixed snapshot $stage"
  & node $builder --projectDir $stage --win --dir --x64 --publish never "--config.directories.output=$out"
  if($LASTEXITCODE -ne 0){throw 'Building the unpacked app failed.'}
  $unpacked=Join-Path $out 'win-unpacked'
  $evidence = & node (Join-Path $PSScriptRoot 'verify-package.cjs') $unpacked $stage
  if($LASTEXITCODE -ne 0){throw 'Archive verification failed.'}
  Write-Output $evidence
  Set-Content -LiteralPath (Join-Path $buildRoot 'archive-verification.json') -Value $evidence -Encoding utf8
  $env:AG_RELIABILITY_SMOKE_DIR=Join-Path $buildRoot 'reliability'
  & node (Join-Path $PSScriptRoot 'smoke-reliability.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed chat, cancellation, storage or backup checks.'}
  $env:AG_RECOVERY_SMOKE_DIR=Join-Path $buildRoot 'recovery'
  & node (Join-Path $PSScriptRoot 'smoke-workspace-recovery.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed isolated history recovery checks.'}
  $env:AG_HISTORY_SMOKE_DIR=Join-Path $buildRoot 'history'
  & node (Join-Path $PSScriptRoot 'smoke-chat-history.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed earlier-history navigation checks.'}
  & node (Join-Path $PSScriptRoot 'smoke-personal-agent.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed its application startup test.'}
  & node (Join-Path $PSScriptRoot 'smoke-usage-reporting.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed its usage consent and restart test.'}
  & node (Join-Path $PSScriptRoot 'smoke-wallet-installed.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed its wallet onboarding and restart test.'}
  $env:AG_RISK_FORK_SMOKE_DIR=Join-Path $buildRoot 'risk-fork'
  & node (Join-Path $PSScriptRoot 'smoke-risk-fork-packaged.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed local Risk Fork enforcement acceptance.'}
  $env:AG_GOOGLE_SMOKE_DIR=Join-Path $buildRoot 'google-workspace'
  & node (Join-Path $PSScriptRoot 'smoke-google-workspace.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed support IPC or the synthetic Google viewer checks.'}
  $env:AG_PARITY_SMOKE_DIR=Join-Path $buildRoot 'parity'
  & node (Join-Path $PSScriptRoot 'smoke-parity.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed capability, remote workspace or backup provenance checks.'}
  $env:AG_ARTWORK_SMOKE_DIR=Join-Path $buildRoot 'artwork'
  & node (Join-Path $PSScriptRoot 'smoke-agent-artwork.cjs') (Join-Path $unpacked 'Agoragentic Desktop.exe')
  if($LASTEXITCODE -ne 0){throw 'The verified archive failed portrait playback checks.'}
  & (Join-Path $PSScriptRoot 'finish-package.ps1') -BuildRoot $buildRoot
} finally {Pop-Location}
