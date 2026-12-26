# Offline checks for the helper's production coordinate and masking functions.
# No desktop capture, UI enumeration or input injection.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$source = Join-Path $PSScriptRoot '..\native\DesktopPilotHelper.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$names = @('Convert-FrameCoordinates','Protect-BitmapFile','Save-UiTarget','Test-UiTarget','Invoke-BackgroundClick')
$functions = $ast.FindAll({
    param($item)
    $item -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -in $names
}, $false)
if ($functions.Count -ne $names.Count) { throw 'Missing production helper function' }
foreach ($fn in $functions) { . ([scriptblock]::Create($fn.Extent.Text)) }

$layouts = foreach ($scale in @(1, 1.25, 1.5, 1.75, 2)) {
    $w = [int](1280 * $scale)
    $h = [int](720 * $scale)
    [System.Drawing.Rectangle]::new(-$w, -200, $w, $h)
    [System.Drawing.Rectangle]::new(0, 0, $w, $h)
    [System.Drawing.Rectangle]::new(1920, 120, $w, $h)
    [System.Drawing.Rectangle]::new(-360, -$h, $w, $h)
}
foreach ($screen in $layouts) {
    # The JPEG and UIA already contain physical pixels. A second scale
    # conversion would move the bottom-right pixel onto another monitor.
    $edge = [pscustomobject]@{ x = $screen.Width - 1; y = $screen.Height - 1 }
    Convert-FrameCoordinates $edge $screen
    if (($edge.x -ne $screen.Right - 1) -or ($edge.y -ne $screen.Bottom - 1)) { throw 'Edge pixel moved' }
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
Write-Output 'Native point, drag and mask checks passed for 20 simulated monitor layouts (100-200%).'

# Also compare actual monitor keys and simulated pairs with unrelated scale
# factors. No display settings, keyboard, pointer or desktop images are used.
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\native\DesktopPilotDisplay.cs'))) -ReferencedAssemblies System.Drawing
$real = [DesktopPilot.Display]::All()
foreach ($display in $real) {
    $r = $display.Bounds
    $sample = [pscustomobject]@{ x=($r.Width-1); y=($r.Height-1) }
    Convert-FrameCoordinates $sample $r
    if ($sample.x -ne ($r.Right-1) -or $sample.y -ne ($r.Bottom-1)) { throw 'Hardware geometry mismatch' }
    Write-Output "Hardware display $($r.Width)x$($r.Height) dpi=$($display.Dpi)"
}
$count = 0
$primary = [Drawing.Rectangle]::new(0,0,2560,1440)
foreach ($left in @(96,120,144,192)) {
    foreach ($right in @(96,120,144,192)) {
        if ($left -eq $right) { continue }
        foreach ($offset in @(@(-1920,90),@(2560,-160),@(-360,-1080),@(420,1440))) {
            $second = [Drawing.Rectangle]::new($offset[0],$offset[1],1920,1080)
            $keys = @('A','B')
            $rects = @($primary,$second)
            $key = [DesktopPilot.Display]::LayoutKey(1,$keys,$rects,@($left,$right))
            if ($key -eq [DesktopPilot.Display]::LayoutKey(1,$keys,$rects,@(($left+1),$right)) -or
                $key -eq [DesktopPilot.Display]::LayoutKey(1,$keys,$rects,@($left,($right+1))) -or
                $key -eq [DesktopPilot.Display]::LayoutKey(0,$keys,$rects,@($left,$right)) -or
                $key -eq [DesktopPilot.Display]::LayoutKey(1,@('A','C'),$rects,@($left,$right))) { throw 'Layout not invalidated' }
            $point = [pscustomobject]@{ x=951; y=433 }
            Convert-FrameCoordinates $point $second
            if ($point.x -ne (951+$offset[0]) -or $point.y -ne (433+$offset[1])) { throw 'Mixed DPI point moved' }
            foreach ($bad in @(@(-1,0),@(0,-1),@(1920,0),@(0,1080))) {
                try {
                    Convert-FrameCoordinates ([pscustomobject]@{ x=$bad[0]; y=$bad[1] }) $second
                    throw 'Unsafe cross-display coordinate'
                } catch { if ($_.Exception.Message -ne 'DISPLAY_COORDINATE_OUT_OF_RANGE') { throw } }
            }
            $count++
        }
    }
}
Write-Output "Mixed DPI simulated display pairs passed: $count"

# Synthetic point lookup. The old and replacement buttons have the same
# accessible text and position, but UIA assigned the replacement a new ID.
function Get-UiElementAtPoint {
    param($X,$Y)
    $script:lookups++
    $id = if ($script:lookups -eq 1) { 'before' } else { 'after' }
    return @{ runtimeId=$id; processId=37; name='Select'; role='ControlType.Button'
        enabled=$true; offscreen=$false; password=$false; automationId='reused'
        bounds=@{x=10;y=10;width=50;height=28} }
}
function Resolve-UiClickTarget { param($Element,$X,$Y) return $Element }
function Get-UiInfo { param($Element) return $Element }
$script:lookups = 0
$original = Get-UiElementAtPoint 11 12
$reference = Save-UiTarget $original 'click'
$script:lookups = 0
$blocked = Invoke-BackgroundClick 11 12 'left' 1 $reference
if ($blocked.ok -or $blocked.error -ne 'UIA_TARGET_CHANGED' -or
    $script:lookups -ne 2 -or $null -ne $script:uiTarget) { throw 'Replaced target was not blocked' }
if (Test-UiTarget $original $reference 'click') { throw 'Stale reference reused' }
Write-Output 'Replaced target rejected before dispatch; reference invalidated'
