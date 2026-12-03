[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$RuntimeRoot,
    [Parameter(Mandatory = $true)][string]$CacheRoot,
    [Parameter(Mandatory = $true)][ValidateSet('cpu', 'vulkan')][string]$Backend
)

$ErrorActionPreference = 'Stop'
$tag = 'b12818'
$expected = @{
    cpu = 'cc1e850be7b46be0e1e425c7c6df7eb2608970748862fd120611a1cd263e9d94'
    vulkan = 'b4ae261e98b2d74a2fa2167175d5f5441a3219fb2592228d207223cb5e961982'
}
$archive = Join-Path $CacheRoot ("llama-{0}{1}.zip" -f $tag, $(if ($Backend -eq 'vulkan') { '-vulkan' } else { '' }))
$runtime = Join-Path (Join-Path $RuntimeRoot 'starter') $(if ($Backend -eq 'vulkan') { 'vulkan' } else { '' })
if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) { throw "Missing cached $Backend archive: $archive" }
if (-not (Test-Path -LiteralPath $runtime -PathType Container)) { throw "Missing runtime directory: $runtime" }

function Hash-File([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Hash-Entry($Entry) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = $Entry.Open()
    try { ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $sha.Dispose() }
}

$archiveHash = Hash-File $archive
if ($archiveHash -ne $expected[$Backend]) { throw "Pinned $Backend archive SHA-256 mismatch: $archive" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
try {
    $entries = @($zip.Entries | Where-Object { -not [string]::IsNullOrEmpty($_.Name) })
    # The CPU tree may contain the separate Vulkan tree; verify only the
    # selected backend directory, matching prepare-engine's flattened files.
    $runtimeFiles = @(Get-ChildItem -LiteralPath $runtime -File | Where-Object { $_.Name -ieq 'llama-server.exe' -or $_.Extension -ieq '.dll' })
    if (-not $runtimeFiles.Count) { throw "No runtime executable/DLL files found under $runtime" }
    $runtimeHashes = [ordered]@{}
    foreach ($file in $runtimeFiles) {
        $matches = @($entries | Where-Object { $_.Name -ieq $file.Name })
        if ($matches.Count -ne 1) { throw "Runtime file does not have exactly one archive entry: $($file.Name) ($($matches.Count))" }
        $expectedFileHash = Hash-Entry $matches[0]
        $actualFileHash = Hash-File $file.FullName
        if ($actualFileHash -ne $expectedFileHash) { throw "Runtime file hash mismatch: $($file.FullName)" }
        $runtimeHashes[$file.Name] = $actualFileHash
    }
    $result = [ordered]@{
        schema = 'evaluation-runtime-verification.v1'
        tag = $tag
        backend = $Backend
        archive = Split-Path -Leaf $archive
        archiveSha256 = $archiveHash
        runtimeFiles = $runtimeHashes
    }
    $result | ConvertTo-Json -Compress
}
finally { $zip.Dispose() }
