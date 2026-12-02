param(
  [Parameter(Mandatory=$true)][string]$ExecutablePath,
  [Parameter(Mandatory=$true)][string]$ReceiptPath,
  [Parameter(Mandatory=$true)][string]$ReadyPath,
  [Parameter(Mandatory=$true)][string]$StopPath,
  [int]$TimeoutMs = 360000
)

$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($ExecutablePath)
$started = [Collections.Generic.HashSet[int]]::new()
$events = [Collections.Generic.List[object]]::new()
$deadline = [Diagnostics.Stopwatch]::StartNew()

function Get-Matches {
  foreach ($p in [Diagnostics.Process]::GetProcesses()) {
    try {
      $path = $p.MainModule.FileName
      if ($path -and ([IO.Path]::GetFullPath($path)).Equals($target, [StringComparison]::OrdinalIgnoreCase)) { $p }
      else { $p.Dispose() }
    } catch { $p.Dispose() }
  }
}

# Baseline PIDs are excluded so an already-running process cannot satisfy the observation.
foreach ($p in Get-Matches) { [void]$started.Add($p.Id); $p.Dispose() }
[IO.File]::WriteAllText($ReadyPath, (ConvertTo-Json @{ ready = $true; target = $target } -Compress))

while (-not (Test-Path -LiteralPath $StopPath) -and $deadline.ElapsedMilliseconds -lt $TimeoutMs) {
  foreach ($p in Get-Matches) {
    if ($started.Contains($p.Id) -or ($events | Where-Object { $_.pid -eq $p.Id })) { $p.Dispose(); continue }
    $row = [ordered]@{ pid = $p.Id; executablePath = $null; startedAt = $null; observedAt = [DateTime]::UtcNow.ToString('o'); exitAt = $null; exitCode = $null; status = 'unknown' }
    try { $row.executablePath = [IO.Path]::GetFullPath($p.MainModule.FileName) } catch {}
    try { $row.startedAt = $p.StartTime.ToUniversalTime().ToString('o') } catch {}
    try {
      # Retain the process handle while waiting; no kill/close/termination operation is used.
      $handle = $p.Handle
      while (-not $p.HasExited -and -not (Test-Path -LiteralPath $StopPath) -and $deadline.ElapsedMilliseconds -lt $TimeoutMs) { [Threading.Thread]::Sleep(50) }
      if ($p.HasExited) {
        $row.exitAt = [DateTime]::UtcNow.ToString('o')
        try { $row.exitCode = $p.ExitCode; $row.status = 'exited' } catch { $row.status = 'unknown' }
      }
    } catch { $row.status = 'unknown' }
    $events.Add([pscustomobject]$row)
    $p.Dispose()
  }
  [Threading.Thread]::Sleep(50)
}

$result = [ordered]@{ schema = 'agoragentic.windows-process-observer.v1'; target = $target; observed = @($events); status = if ($events.Count) { 'observed' } else { 'not-observed' }; timedOut = ($deadline.ElapsedMilliseconds -ge $TimeoutMs); stopped = (Test-Path -LiteralPath $StopPath); finishedAt = [DateTime]::UtcNow.ToString('o') }
[IO.File]::WriteAllText($ReceiptPath, (ConvertTo-Json $result -Depth 6))
