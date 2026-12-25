# Offline checks for the helper's production coordinate and masking functions.
# No desktop capture, UI enumeration or input injection.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$source = Join-Path $PSScriptRoot '..\native\DesktopPilotHelper.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$names = @('Convert-FrameCoordinates','Protect-BitmapFile')
$functions = $ast.FindAll({
    param($item)
    $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -in $names
}, $false)
if ($functions.Count -ne $names.Count) { throw 'Missing production helper function' }
foreach ($fn in $functions) { . ([scriptblock]::Create($fn.Extent.Text)) }

foreach ($screen in @(
    [System.Drawing.Rectangle]::new(-1920,-200,1920,1080),
    [System.Drawing.Rectangle]::new(0,0,1920,1080),
    [System.Drawing.Rectangle]::new(1920,120,1280,720)
)) {
    $req = '{"x":20,"y":39,"x1":0,"y1":0,"x2":100,"y2":200}' | ConvertFrom-Json
    Convert-FrameCoordinates $req $screen
    if (($req.x -ne ($screen.X + 20)) -or ($req.y -ne ($screen.Y + 39)) -or
        ($req.x1 -ne $screen.X) -or ($req.y1 -ne $screen.Y) -or
        ($req.x2 -ne ($screen.X + 100)) -or ($req.y2 -ne ($screen.Y + 200))) {
        throw 'Point or drag coordinate mismatch'
    }
    $tempFile = Join-Path ([IO.Path]::GetTempPath()) ('pilot-mask-' + [guid]::NewGuid().ToString('N') + '.jpg')
    try {
        $tile = [System.Drawing.Bitmap]::new(64,64)
        try {
            $g = [System.Drawing.Graphics]::FromImage($tile)
            try { $g.Clear([System.Drawing.Color]::White) } finally { $g.Dispose() }
            $tile.Save($tempFile,[System.Drawing.Imaging.ImageFormat]::Jpeg)
        } finally { $tile.Dispose() }
        $rect = @{ x = $screen.X + 16; y = $screen.Y + 16; width = 32; height = 32 }
        Protect-BitmapFile $tempFile @($rect) $screen
        $masked = [System.Drawing.Bitmap]::FromFile($tempFile)
        try {
            if (($masked.GetPixel(32,32).R -gt 10) -or ($masked.GetPixel(5,5).R -lt 245)) {
                throw 'Mask did not cover only the intended area'
            }
        } finally { $masked.Dispose() }
    } finally {
        if (Test-Path -LiteralPath $tempFile) { Remove-Item -LiteralPath $tempFile }
    }
}
Write-Output 'Native point, drag and mask checks passed for three simulated monitor layouts.'
