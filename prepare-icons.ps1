
Add-Type -AssemblyName System.Drawing

$source = Join-Path (Get-Location) "public\pwa-maskable-512x512.png"
$standard = Join-Path (Get-Location) "public\pwa-512x512.png"
$maskable = Join-Path (Get-Location) "public\pwa-maskable-512x512.png"

# Preserve the original generated images
$backup = "E:\FinPulse-icon-backups"
New-Item -ItemType Directory -Force -Path $backup | Out-Null

Copy-Item $standard (Join-Path $backup "original-standard.png") -Force
Copy-Item $maskable (Join-Path $backup "original-maskable.png") -Force

$sourceImage = [System.Drawing.Image]::FromFile($source)

try {
    # Standard 512x512 icon
    $standardBitmap = New-Object System.Drawing.Bitmap(512, 512)
    $g = [System.Drawing.Graphics]::FromImage($standardBitmap)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.DrawImage($sourceImage, 0, 0, 512, 512)
    $g.Dispose()
    $standardBitmap.Save($standard, [System.Drawing.Imaging.ImageFormat]::Png)
    $standardBitmap.Dispose()

    # Maskable icon with additional safe-area padding
    $maskBitmap = New-Object System.Drawing.Bitmap(512, 512)
    $mg = [System.Drawing.Graphics]::FromImage($maskBitmap)
    $mg.Clear([System.Drawing.Color]::FromArgb(255, 8, 20, 55))
    $mg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $mg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $mg.DrawImage($sourceImage, 76, 76, 360, 360)
    $mg.Dispose()
    $maskBitmap.Save($maskable, [System.Drawing.Imaging.ImageFormat]::Png)
    $maskBitmap.Dispose()
}
finally {
    $sourceImage.Dispose()
}

Write-Host "Both icons generated successfully."
