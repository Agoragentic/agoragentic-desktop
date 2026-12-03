$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$destination = Join-Path (Split-Path $PSScriptRoot) '.build-cache'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
$cards = @(
    @{ name = 'vision-A.png'; code = 'K7M4-29'; total = '$42.60' },
    @{ name = 'vision-B.png'; code = 'P8R2-63'; total = '$17.35' }
)
foreach ($card in $cards) {
    $bitmap = New-Object System.Drawing.Bitmap(640, 360)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $font = New-Object System.Drawing.Font('Consolas', 28, [System.Drawing.FontStyle]::Bold)
    $small = New-Object System.Drawing.Font('Consolas', 20)
    try {
        $graphics.Clear([System.Drawing.Color]::White)
        $graphics.DrawString('TEST RECEIPT', $font, [System.Drawing.Brushes]::Navy, 30, 25)
        $graphics.DrawString(('Reference: ' + $card.code), $small, [System.Drawing.Brushes]::Black, 30, 110)
        $graphics.DrawString(('Total: ' + $card.total), $small, [System.Drawing.Brushes]::Black, 30, 180)
        $graphics.FillRectangle([System.Drawing.Brushes]::DarkOrange, 30, 270, 90, 40)
        $bitmap.Save((Join-Path $destination $card.name), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $font.Dispose(); $small.Dispose(); $bitmap.Dispose() }
}
