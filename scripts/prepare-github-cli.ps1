$ErrorActionPreference = 'Stop'
function Get-StreamDigest($stream) {
    $digest = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($digest.ComputeHash($stream)).Replace('-', '') }
    finally { $digest.Dispose() }
}
function Get-FileDigest($file) {
    $stream = [IO.File]::OpenRead($file)
    try { return Get-StreamDigest $stream }
    finally { $stream.Dispose() }
}
$root = Split-Path $PSScriptRoot
$cache = Join-Path $root '.vendor-cache'
$dest = Join-Path $root 'vendor/github-cli'
$version = '2.106.0'
$archiveName = "gh_${version}_windows_amd64.zip"
$archive = Join-Path $cache $archiveName
$expected = 'd406f442ca0baa3d3e9c695e9cded1aa48e67dad3294b8947e5ab84f980b4844'
New-Item -ItemType Directory -Force $cache,$dest | Out-Null
if (!(Test-Path -LiteralPath $archive) -or (Get-FileDigest $archive) -ne $expected) {
    $part = Join-Path $cache ([guid]::NewGuid().ToString() + '.partial')
    try {
        & curl.exe -fsSL --retry 3 --connect-timeout 25 -o $part "https://github.com/cli/cli/releases/download/v$version/$archiveName"
        if ($LASTEXITCODE -ne 0 -or (Get-FileDigest $part) -ne $expected) { throw 'Could not verify the GitHub CLI distribution.' }
        Move-Item -LiteralPath $part -Destination $archive -Force
    } finally {
        if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
    }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
    foreach ($entry in @('bin/gh.exe','LICENSE')) {
        $target = Join-Path $dest (Split-Path $entry -Leaf)
        $member = $zip.GetEntry($entry)
        if (Test-Path -LiteralPath $target) {
            $stream = $member.Open()
            try { $wanted = Get-StreamDigest $stream }
            finally { $stream.Dispose() }
            if ((Get-FileDigest $target) -eq $wanted) { continue }
        }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($member, $target, $true)
    }
} finally { $zip.Dispose() }
