param(
  [Parameter(Mandatory=$true)][string]$WavPath,
  [ValidateSet('en-US')][string]$Language = 'en-US'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$culture = [Globalization.CultureInfo]::GetCultureInfo($Language)
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($culture)
try {
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $engine.SetInputToWaveFile($WavPath)
  $parts = New-Object System.Collections.Generic.List[string]
  $confidence = New-Object System.Collections.Generic.List[double]
  while ($true) {
    try { $result = $engine.Recognize() }
    catch [InvalidOperationException] {
      # SAPI raises this at end-of-input after SetInputToWaveFile has drained.
      break
    }
    if ($null -eq $result) { break }
    if (-not [string]::IsNullOrWhiteSpace($result.Text)) {
      [void]$parts.Add($result.Text.Trim())
      [void]$confidence.Add([double]$result.Confidence)
    }
  }
  if ($parts.Count -eq 0) { throw 'No speech was recognized.' }
  $average = ($confidence | Measure-Object -Average).Average
  [Console]::Out.WriteLine((@{text=($parts -join ' '); confidence=[double]$average} | ConvertTo-Json -Compress))
} finally {
  $engine.Dispose()
}
