$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bridge = Join-Path $root 'vendor\voice\recognize.ps1'
$notice = Join-Path $root 'vendor\voice\README.md'
if (!(Test-Path -LiteralPath $notice -PathType Leaf)) { throw 'Missing dictation runtime notice.' }
$tokens = $null
$errors = $null
[void][Management.Automation.Language.Parser]::ParseFile($bridge, [ref]$tokens, [ref]$errors)
if ($errors) { throw "Invalid dictation bridge: $($errors[0].Message)" }
Write-Output 'Verified Windows dictation bridge syntax and runtime notice.'
