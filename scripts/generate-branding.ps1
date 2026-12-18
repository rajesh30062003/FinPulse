param(
  [string]$Root = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$logoSrc = Join-Path $Root 'public\pwa-512x512.png'
$maskableSrc = Join-Path $Root 'public\pwa-maskable-512x512.png'

if (!(Test-Path $logoSrc)) { throw "Missing official logo: $logoSrc" }
if (!(Test-Path $maskableSrc)) { throw "Missing maskable logo: $maskableSrc" }

$iconsDir = Join-Path $Root 'public\icons'
$srcAssetsDir = Join-Path $Root 'src\assets'
New-Item -ItemType Directory -Force -Path $iconsDir | Out-Null
New-Item -ItemType Directory -Force -Path $srcAssetsDir | Out-Null

function Save-ResizedPng {
  param(
    [System.Drawing.Image]$Image,
    [int]$Width,
    [int]$Height,
    [string]$OutPath
  )
  $dir = Split-Path -Parent $OutPath
  if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

  $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $g.DrawImage($Image, 0, 0, $Width, $Height)
    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }
}

function Save-RoundPng {
  param(
    [System.Drawing.Image]$Image,
    [int]$Size,
    [string]$OutPath
  )
  $dir = Split-Path -Parent $OutPath
  if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::Transparent)
    $gp.AddEllipse(0, 0, $Size - 1, $Size - 1)
    $g.SetClip($gp)
    $g.DrawImage($Image, 0, 0, $Size, $Size)
    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $gp.Dispose()
    $g.Dispose()
    $bmp.Dispose()
  }
}

function Save-SplashPng {
  param(
    [System.Drawing.Image]$Image,
    [int]$Width,
    [int]$Height,
    [string]$OutPath
  )
  $dir = Split-Path -Parent $OutPath
  if (!(Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }

  $bmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

    $bgStart = [System.Drawing.Color]::FromArgb(255, 8, 20, 55)
    $bgEnd = [System.Drawing.Color]::FromArgb(255, 9, 13, 22)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.Point(0, 0)),
      (New-Object System.Drawing.Point($Width, $Height)),
      $bgStart,
      $bgEnd
    )
    $g.FillRectangle($brush, 0, 0, $Width, $Height)
    $brush.Dispose()

    $minDim = [Math]::Min($Width, $Height)
    $logoSize = [int]([Math]::Round($minDim * 0.26))
    if ($logoSize -lt 96) { $logoSize = 96 }
    $x = [int](($Width - $logoSize) / 2)
    $y = [int](($Height - $logoSize) / 2 - ($logoSize * 0.08))

    # Subtle rounded border card for the official square icon
    $pad = [int]([Math]::Max(4, $logoSize * 0.04))
    $rx = $x - $pad
    $ry = $y - $pad
    $rw = $logoSize + ($pad * 2)
    $glowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(40, 59, 130, 246))
    $g.FillRectangle($glowBrush, $rx, $ry, $rw, $rw)
    $glowBrush.Dispose()

    $g.DrawImage($Image, $x, $y, $logoSize, $logoSize)

    # Crisp brand wordmark below logo
    $fontSize = [float]([Math]::Max(14, $logoSize * 0.16))
    $font = New-Object System.Drawing.Font('Segoe UI', $fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $subFont = New-Object System.Drawing.Font('Segoe UI', [float]([Math]::Max(10, $logoSize * 0.08)), [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center

    $titleBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $subBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(200, 148, 163, 184))
    $g.DrawString('FinPulse', $font, $titleBrush, ($Width / 2.0), ($y + $logoSize + ($logoSize * 0.14)), $sf)
    $g.DrawString('Smart Personal Finance Vault', $subFont, $subBrush, ($Width / 2.0), ($y + $logoSize + ($logoSize * 0.36)), $sf)

    $font.Dispose()
    $subFont.Dispose()
    $sf.Dispose()
    $titleBrush.Dispose()
    $subBrush.Dispose()

    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }
}

function Save-OgImage {
  param(
    [System.Drawing.Image]$Image,
    [string]$OutPath
  )
  $W = 1200; $H = 630
  $bmp = New-Object System.Drawing.Bitmap($W, $H, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

    $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
      (New-Object System.Drawing.Point(0, 0)),
      (New-Object System.Drawing.Point($W, $H)),
      ([System.Drawing.Color]::FromArgb(255, 8, 20, 55)),
      ([System.Drawing.Color]::FromArgb(255, 9, 13, 22))
    )
    $g.FillRectangle($bgBrush, 0, 0, $W, $H)
    $bgBrush.Dispose()

    # Official logo on left
    $logoDim = 300
    $g.DrawImage($Image, 110, 165, $logoDim, $logoDim)

    # Typography on right
    $titleFont = New-Object System.Drawing.Font('Segoe UI', 68, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
    $subFont = New-Object System.Drawing.Font('Segoe UI', 28, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
    $tagFont = New-Object System.Drawing.Font('Segoe UI', 20, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)

    $whiteBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $mutedBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 148, 163, 184))
    $accentBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 96, 165, 250))

    $g.DrawString('FINPULSE VAULT', $tagFont, $accentBrush, 470, 195)
    $g.DrawString('FinPulse', $titleFont, $whiteBrush, 466, 230)
    $g.DrawString('Smart Personal Finance, Ledger & Wealth Analytics', $subFont, $mutedBrush, 470, 325)
    $g.DrawString('Web App + Signed Android APK Releases', $tagFont, $whiteBrush, 470, 390)

    $titleFont.Dispose()
    $subFont.Dispose()
    $tagFont.Dispose()
    $whiteBrush.Dispose()
    $mutedBrush.Dispose()
    $accentBrush.Dispose()

    $bmp.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
  } finally {
    $g.Dispose()
    $bmp.Dispose()
  }
}

function Save-FaviconIco {
  param(
    [string]$Png16Path,
    [string]$Png32Path,
    [string]$OutIcoPath
  )
  $p16 = [System.IO.File]::ReadAllBytes($Png16Path)
  $p32 = [System.IO.File]::ReadAllBytes($Png32Path)

  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  try {
    # ICONDIR: reserved(2)=0, type(2)=1, count(2)=2
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]2)

    $offset = 6 + (16 * 2)

    # Entry 1: 16x16 PNG
    $bw.Write([Byte]16)
    $bw.Write([Byte]16)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$p16.Length)
    $bw.Write([UInt32]$offset)
    $offset += $p16.Length

    # Entry 2: 32x32 PNG
    $bw.Write([Byte]32)
    $bw.Write([Byte]32)
    $bw.Write([Byte]0)
    $bw.Write([Byte]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]32)
    $bw.Write([UInt32]$p32.Length)
    $bw.Write([UInt32]$offset)

    $bw.Write($p16)
    $bw.Write($p32)
    [System.IO.File]::WriteAllBytes($OutIcoPath, $ms.ToArray())
  } finally {
    $bw.Dispose()
    $ms.Dispose()
  }
}

$logoImg = [System.Drawing.Image]::FromFile($logoSrc)
$maskImg = [System.Drawing.Image]::FromFile($maskableSrc)

try {
  # 1. Web & PWA & Bundled App Logo Sizes
  $fav16 = Join-Path $Root 'public\favicon-16x16.png'
  $fav32 = Join-Path $Root 'public\favicon-32x32.png'
  Save-ResizedPng -Image $logoImg -Width 16 -Height 16 -OutPath $fav16
  Save-ResizedPng -Image $logoImg -Width 32 -Height 32 -OutPath $fav32
  Save-FaviconIco -Png16Path $fav16 -Png32Path $fav32 -OutIcoPath (Join-Path $Root 'public\favicon.ico')
  Save-ResizedPng -Image $logoImg -Width 64 -Height 64 -OutPath (Join-Path $iconsDir 'finpulse-logo-64.png')
  Save-ResizedPng -Image $logoImg -Width 128 -Height 128 -OutPath (Join-Path $iconsDir 'finpulse-logo-128.png')
  Save-ResizedPng -Image $logoImg -Width 192 -Height 192 -OutPath (Join-Path $iconsDir 'finpulse-logo-192.png')
  Save-ResizedPng -Image $logoImg -Width 180 -Height 180 -OutPath (Join-Path $Root 'public\apple-touch-icon.png')
  Save-ResizedPng -Image $logoImg -Width 128 -Height 128 -OutPath (Join-Path $srcAssetsDir 'finpulse-logo.png')
  Save-OgImage -Image $logoImg -OutPath (Join-Path $Root 'public\og-finpulse.png')

  # 2. Android Mipmap Launcher Icons
  $resDir = Join-Path $Root 'android\app\src\main\res'
  $mipmaps = @{
    'mipmap-mdpi'    = @{ icon = 48;  fg = 108 }
    'mipmap-hdpi'    = @{ icon = 72;  fg = 162 }
    'mipmap-xhdpi'   = @{ icon = 96;  fg = 216 }
    'mipmap-xxhdpi'  = @{ icon = 144; fg = 324 }
    'mipmap-xxxhdpi' = @{ icon = 192; fg = 432 }
  }
  foreach ($dir in $mipmaps.Keys) {
    $sz = $mipmaps[$dir]
    Save-ResizedPng -Image $logoImg -Width $sz.icon -Height $sz.icon -OutPath (Join-Path $resDir "$dir\ic_launcher.png")
    Save-RoundPng -Image $logoImg -Size $sz.icon -OutPath (Join-Path $resDir "$dir\ic_launcher_round.png")
    Save-ResizedPng -Image $maskImg -Width $sz.fg -Height $sz.fg -OutPath (Join-Path $resDir "$dir\ic_launcher_foreground.png")
  }

  # 3. Android Branded Splash Screens
  $splashes = @{
    'drawable'                = @(480, 320)
    'drawable-port-mdpi'      = @(320, 480)
    'drawable-port-hdpi'      = @(480, 800)
    'drawable-port-xhdpi'     = @(720, 1280)
    'drawable-port-xxhdpi'    = @(960, 1600)
    'drawable-port-xxxhdpi'   = @(1280, 1920)
    'drawable-land-mdpi'      = @(480, 320)
    'drawable-land-hdpi'      = @(800, 480)
    'drawable-land-xhdpi'     = @(1280, 720)
    'drawable-land-xxhdpi'    = @(1600, 960)
    'drawable-land-xxxhdpi'   = @(1920, 1280)
  }
  foreach ($dir in $splashes.Keys) {
    $dims = $splashes[$dir]
    Save-SplashPng -Image $logoImg -Width $dims[0] -Height $dims[1] -OutPath (Join-Path $resDir "$dir\splash.png")
  }
} finally {
  $logoImg.Dispose()
  $maskImg.Dispose()
}

Write-Host 'Generated all official FinPulse web, OG, favicon, and Android launcher/splash branding assets.'
