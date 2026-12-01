param([Parameter(Mandatory=$true)][string]$BuildRoot)
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Split-Path $PSScriptRoot)).Path
$cache=Join-Path $root '.build-cache'
$buildRoot=(Resolve-Path $BuildRoot).Path
$packages=(Join-Path $cache 'packages')+[IO.Path]::DirectorySeparatorChar
if(!$buildRoot.StartsWith($packages,[StringComparison]::OrdinalIgnoreCase)){throw 'Unexpected packaging snapshot path.'}
$buildId=Split-Path $buildRoot -Leaf
$stage=Join-Path $buildRoot 'project'
$basis=Join-Path $buildRoot 'output/win-unpacked'
if(!(Test-Path -LiteralPath (Join-Path $buildRoot 'archive-verification.json'))){throw 'No verified archive receipt.'}
$env:ELECTRON_BUILDER_CACHE=Join-Path $cache 'electron-builder'
$env:ELECTRON_BUILDER_TEMP=Join-Path $cache 'temp'
$env:TEMP=$env:ELECTRON_BUILDER_TEMP
$env:TMP=$env:TEMP
$attempt=[guid]::NewGuid().ToString('N')
$unpacked=Join-Path $buildRoot "distribution-$attempt"
$out=Join-Path $buildRoot "artifacts-$attempt"
New-Item -ItemType Directory -Force $unpacked,$out | Out-Null
function Copy-Tree($from,$to) {
  & robocopy.exe $from $to /E /XJ /NFL /NDL /NJH /NJS /NP /R:2 /W:1 /MT:16 | Out-Null
  if($LASTEXITCODE -ge 8){throw "Could not copy $from"}
}
# Whitelist the Windows distribution from the verified builder output. The
# Electron npm package's dist directory is not authoritative on CI: electron-
# builder downloads the exact runtime into win-unpacked, while root and staged
# node_modules may intentionally omit it. Keep this list locked and fail closed
# if Electron adds or removes a top-level runtime file unexpectedly.
$electronFiles=@(
  'chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll',
  'dxcompiler.dll','electron_wer.dll','ffmpeg.dll','icudtl.dat','resources.pak',
  'snapshot_blob.bin','v8_context_snapshot.bin','vk_swiftshader_icd.json',
  'vk_swiftshader.dll','vulkan-1.dll'
)
$fixedFiles=@('Agoragentic Desktop.exe','THIRD-PARTY-NOTICES.txt','LICENSE.electron.txt','LICENSES.chromium.html')
$basisFiles=@(Get-ChildItem -LiteralPath $basis -File | ForEach-Object Name)
$allowedFiles=@($electronFiles+$fixedFiles)
$unexpected=@($basisFiles | Where-Object {$_ -notin $allowedFiles})
if($unexpected.Count){throw "Unexpected Windows runtime files: $($unexpected -join ', ')"}
$missing=@($electronFiles | Where-Object {$_ -notin $basisFiles})
if($missing.Count){throw "Missing required Windows runtime files: $($missing -join ', ')"}
$files=$allowedFiles
foreach($name in $files | Select-Object -Unique) {
  $source=Join-Path $basis $name
  if(Test-Path -LiteralPath $source){Copy-Item -LiteralPath $source -Destination $unpacked}
}
foreach($dir in @('licenses','locales','resources')){Copy-Tree (Join-Path $basis $dir) (Join-Path $unpacked $dir)}
& node (Join-Path $PSScriptRoot 'verify-package.cjs') $unpacked $stage
if($LASTEXITCODE -ne 0){throw 'Distribution copy failed archive verification.'}
$builder=Join-Path $stage 'node_modules/electron-builder/cli.js'
  # Windows code signing with your own certificate: set CSC_LINK (path to your .pfx) and CSC_KEY_PASSWORD before
  # packaging (see docs/RELEASING.md). Without them the installer is built unsigned, as before.
  $signArgs=@()
  if($env:CSC_LINK -or $env:WIN_CSC_LINK){$signArgs=@('--config.win.signExecutable=true'); Write-Output 'Signing the installer with your certificate.'}
  & node $builder --projectDir $stage --prepackaged $unpacked --win nsis zip --x64 --publish never "--config.directories.output=$out" @signArgs
  if($LASTEXITCODE -ne 0){throw 'Creating the installer failed.'}
  $release = Join-Path $root 'release'
  New-Item -ItemType Directory -Force $release | Out-Null
  foreach($item in Get-ChildItem -LiteralPath $out -File) {
    if($item.Name -like 'Agoragentic-Desktop-*.exe*' -or $item.Name -like 'Agoragentic-Desktop-*.zip'){
      $pending=Join-Path $release ($item.Name + '.' + $buildId + '.partial')
      Copy-Item -LiteralPath $item.FullName -Destination $pending
      $destination=Join-Path $release $item.Name
      if(Test-Path -LiteralPath $destination){[IO.File]::Replace($pending,$destination,(Join-Path $buildRoot ($item.Name + ".previous")))}else{[IO.File]::Move($pending,$destination)}
    }
  }
  $canonical=[IO.Path]::GetFullPath((Join-Path $release 'win-unpacked'))
  $replacement=[IO.Path]::GetFullPath((Join-Path $release ("win-unpacked."+$buildId)))
  $old=[IO.Path]::GetFullPath((Join-Path $buildRoot 'previous-unpacked'))
  if((Split-Path $canonical) -ne $release -or (Split-Path $replacement) -ne $release -or (Split-Path $old) -ne $buildRoot) {throw 'Unexpected unpacked output path.'}
  Copy-Tree $unpacked $replacement
  & node (Join-Path $PSScriptRoot 'verify-package.cjs') $replacement $stage
  if($LASTEXITCODE -ne 0){throw 'Unpacked copy verification failed.'}
  if(Test-Path -LiteralPath $canonical){[IO.Directory]::Move($canonical,$old)}
  try{[IO.Directory]::Move($replacement,$canonical)}catch{
    if((Test-Path -LiteralPath $old) -and !(Test-Path -LiteralPath $canonical)){[IO.Directory]::Move($old,$canonical)};throw
  }
  & (Join-Path $PSScriptRoot 'stage-release.ps1')
  Set-Content -LiteralPath (Join-Path $buildRoot 'installer-output.txt') -Value $out
  Set-Content -LiteralPath (Join-Path $cache 'verified-build.txt') -Value $buildRoot
  Write-Output "Verified unpacked app at $canonical"
