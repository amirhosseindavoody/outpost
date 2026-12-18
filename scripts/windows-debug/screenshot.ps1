# Saves a PNG of the whole Windows desktop into $env:DBG_OUT (or the current
# folder), for a debug session command: & "$env:DBG_TOOLS/screenshot.ps1" app
param([string] $Name = 'screen')

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bitmap = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
    $folder = if ($env:DBG_OUT) { $env:DBG_OUT } else { (Get-Location).Path }
    $path = Join-Path $folder "$Name.png"
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    Write-Output "screenshot $Name.png ($($bounds.Width)x$($bounds.Height))"
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
}
