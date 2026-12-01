$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$release = Join-Path $root 'release'
New-Item -ItemType Directory -Path $release -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'THIRD-PARTY-NOTICES.txt') -Destination (Join-Path $release 'THIRD-PARTY-NOTICES.txt') -Force
foreach ($file in @('spacegrotesk-OFL.txt','inter-OFL.txt','jetbrainsmono-OFL.txt')) {
  Copy-Item -LiteralPath (Join-Path $root "ui\$file") -Destination (Join-Path $release $file) -Force
}
Write-Output "Staged release notices in $release"
