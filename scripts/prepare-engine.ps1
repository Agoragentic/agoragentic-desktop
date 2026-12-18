$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot
$cache = Join-Path $root '.vendor-cache'
$dest = Join-Path $root 'vendor\starter'
New-Item -ItemType Directory -Path $cache,$dest -Force | Out-Null

function Get-Sha256($path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($path)
        try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}

function Get-VerifiedFile($url, $path, $expected) {
    if ((Test-Path -LiteralPath $path) -and (Get-Sha256 $path) -eq $expected.ToLowerInvariant()) { return }
    $part = "$path.partial"
    curl.exe -fLsS --retry 3 --connect-timeout 25 -o $part $url
    if ($LASTEXITCODE -ne 0 -or (Get-Sha256 $part) -ne $expected.ToLowerInvariant()) {
        Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        throw "Could not verify download from $url"
    }
    Move-Item -LiteralPath $part -Destination $path -Force
}

$tag = 'b12818'
$zip = Join-Path $cache "llama-$tag.zip"
Get-VerifiedFile "https://github.com/ggml-org/llama.cpp/releases/download/$tag/llama-$tag-bin-win-cpu-x64.zip" $zip 'cc1e850be7b46be0e1e425c7c6df7eb2608970748862fd120611a1cd263e9d94'
$unpacked = Join-Path $cache $tag
if (!(Test-Path -LiteralPath (Join-Path $unpacked '.extracted'))) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if (Test-Path -LiteralPath $unpacked) { throw "Incomplete CPU runtime cache at $unpacked. Select a fresh cache directory." }
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpacked)
    New-Item -ItemType File -Path (Join-Path $unpacked '.extracted') -Force | Out-Null
}
$server = Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter 'llama-server.exe' | Select-Object -First 1
if (!$server) {throw 'Missing llama-server.exe in runtime archive'}
foreach ($file in (@($server) + @(Get-ChildItem -LiteralPath $server.DirectoryName -Filter '*.dll' -File))) {
    $target = Join-Path $dest $file.Name
    if (!(Test-Path -LiteralPath $target) -or (Get-Sha256 $target) -ne (Get-Sha256 $file.FullName)) {
        Copy-Item -LiteralPath $file.FullName -Destination $target -Force
    }
}
$licenses = Join-Path $dest 'licenses'
New-Item -Path $licenses -ItemType Directory -Force | Out-Null
foreach($file in (Get-ChildItem -LiteralPath $unpacked -Recurse -File | Where-Object {$_.Name -match '(?i)license|copying|notice'})) {
    $rel = $file.FullName.Substring($unpacked.Length+1) -replace '[/\\]', '_'
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $licenses $rel) -Force
}
$gpuZip = Join-Path $cache "llama-$tag-vulkan.zip"
Get-VerifiedFile "https://github.com/ggml-org/llama.cpp/releases/download/$tag/llama-$tag-bin-win-vulkan-x64.zip" $gpuZip 'b4ae261e98b2d74a2fa2167175d5f5441a3219fb2592228d207223cb5e961982'
$gpuDest = Join-Path $dest 'vulkan'
New-Item -ItemType Directory -Path $gpuDest -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::OpenRead($gpuZip)
try {
    foreach ($item in $archive.Entries) {
        if ($item.Name -eq 'llama-server.exe' -or $item.Name -like '*.dll' -or $item.Name -match '(?i)license|copying|notice') {
            $target = Join-Path $gpuDest $item.Name
            if (Test-Path -LiteralPath $target) {
                $hash = [Security.Cryptography.SHA256]::Create()
                $stream = $item.Open()
                try { $expected = ([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-','') }
                finally { $stream.Dispose(); $hash.Dispose() }
                if ((Get-Sha256 $target) -eq $expected) { continue }
            }
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($item,$target,$true)
        }
    }
} finally { $archive.Dispose() }
if (!(Test-Path -LiteralPath (Join-Path $gpuDest 'ggml-vulkan.dll'))) {throw 'Missing GPU runtime backend.'}
$qwen = 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67'
foreach ($doc in @(@("https://raw.githubusercontent.com/ggml-org/llama.cpp/$tag/LICENSE",'llama.cpp-LICENSE.txt'),@("$qwen/LICENSE",'Qwen-LICENSE.txt'))) {
    $out = Join-Path $licenses $doc[1]
    curl.exe -fLsS --retry 3 -o $out $doc[0]
    if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $out).Length -lt 500) {throw "License download failed for $out"}
}
Get-VerifiedFile "$qwen/qwen2.5-0.5b-instruct-q4_k_m.gguf" (Join-Path $dest 'starter.gguf') '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
$liquidDest = Join-Path $dest 'liquid'
& node (Join-Path $PSScriptRoot 'bundle-liquid.cjs') --destination $liquidDest
if ($LASTEXITCODE -ne 0) { throw 'The prepared Liquid Fusion model pair could not be verified for packaging.' }
Write-Output 'Verified Liquid Fusion model and projector from the prepared local cache.'
Write-Output 'Verified Windows CPU and Vulkan engines and Qwen starter model.'
