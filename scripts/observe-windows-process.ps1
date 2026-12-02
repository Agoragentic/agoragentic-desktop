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
      # Retain a handle while the process is alive so ExitCode remains readable
      # after termination. If acquisition fails, later reads may remain unknown;
      # retries after exit cannot recover a safe exit code.
      $handle = $null
      try { $handle = $p.Handle } catch { }
      # The caller may create StopPath immediately after the child exits. Drain
      # briefly after that signal and refresh before reading HasExited/ExitCode.
      $exited = $false
      $drain = $null
      while ($deadline.ElapsedMilliseconds -lt $TimeoutMs) {
        try { $p.Refresh(); if ($p.HasExited) { $exited = $true; break } } catch { }
        if (Test-Path -LiteralPath $StopPath) {
          if ($null -eq $drain) { $drain = [Diagnostics.Stopwatch]::StartNew() }
          if ($drain.ElapsedMilliseconds -ge 2000) { break }
        }
        [Threading.Thread]::Sleep(25)
      }
      if ($exited) {
        $row.exitAt = [DateTime]::UtcNow.ToString('o')
        [void]$p.WaitForExit(0)
        $p.Refresh()
        $code = $p.ExitCode
        if ($code -is [int]) {
          $row.exitCode = $code
          $row.status = 'exited'
        }
      }
    } catch {
      # Preserve unknown when the process cannot be read safely; never infer a
      # successful installer exit from a failed observation.
      $row.status = 'unknown'
    }
    $events.Add([pscustomobject]$row)
    $p.Dispose()
  }
  [Threading.Thread]::Sleep(50)
}

$result = [ordered]@{ schema = 'agoragentic.windows-process-observer.v1'; target = $target; observed = @($events); status = if ($events.Count) { 'observed' } else { 'not-observed' }; timedOut = ($deadline.ElapsedMilliseconds -ge $TimeoutMs); stopped = (Test-Path -LiteralPath $StopPath); finishedAt = [DateTime]::UtcNow.ToString('o') }
[IO.File]::WriteAllText($ReceiptPath, (ConvertTo-Json $result -Depth 6))
