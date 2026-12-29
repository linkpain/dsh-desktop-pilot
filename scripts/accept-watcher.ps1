# Offline test for Windows PowerShell 5.1. Replace both pixel sources with
# generated colors before compiling the watcher. Do not call a screen API.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$source = [IO.File]::ReadAllText((Join-Path $root 'native/DesktopPilotHelper.ps1'))
$start = $source.IndexOf('public static class DesktopPilotWatcher')
$end = $source.IndexOf("'@", $start)
if ($start -lt 0 -or $end -lt $start) { throw 'Watcher source missing' }
$body = $source.Substring($start, $end - $start)
$body = $body.Replace('System.Windows.Forms.Cursor.Position', 'new Point(30, 40)')
$body = $body.Replace('graphics.CopyFromScreen(bounds.Location, Point.Empty, bounds.Size);', 'Fixture.Full(graphics);')
$body = $body.Replace('g.CopyFromScreen(tile.Location, Point.Empty, tile.Size);', 'Fixture.Tile(g, tile);')
$body = $body.Replace('Local\DesktopPilot.Watch.v3', 'Local\PilotTest-' + $PID)
if ($body -match 'CopyFromScreen|Forms.Cursor|DesktopPilot.Watch.v3') { throw 'Fixture did not replace every source' }
$fixture = @'
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
namespace DesktopPilot {
    public class Display {
        public static void PhysicalPixels() {}
        public static Display At(int index) { return new Display(); }
        public string Key = "synthetic";
        public Rectangle Bounds = new Rectangle(-320, 0, 640, 360);
    }
}
public static class Fixture {
    public static volatile bool Changed;
    public static int Frames, Tiles;
    public static void Full(Graphics g) { g.Clear(Changed ? Color.Blue : Color.White); Interlocked.Increment(ref Frames); }
    public static int ClickTiles;
    public static void Tile(Graphics g, Rectangle rect) { if (rect.Contains(300,330)) Interlocked.Increment(ref ClickTiles); g.Clear(Changed ? Color.Blue : Color.White); Interlocked.Increment(ref Tiles); }
}
'@
Add-Type -TypeDefinition ($fixture + [Environment]::NewLine + $body) -ReferencedAssemblies 'System.Drawing','System.Core'
function Wait-PilotSample([scriptblock]$Condition) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while (-not (& $Condition)) {
        if ($clock.ElapsedMilliseconds -gt 4500) { throw 'Timed out waiting for synthetic samples' }
        Start-Sleep -Milliseconds 20
    }
}
$holder = [Threading.Mutex]::new($false, ('Local\PilotTest-' + $PID))
try {
    try {
        [DesktopPilotWatcher]::Start(0,0,'synthetic')
        throw 'Started a second watcher'
    } catch {
        if ($_.Exception.Message -notmatch 'PILOT_DESKTOP_BUSY') { throw }
    }
} finally { $holder.Dispose() }
try {
    [DesktopPilotWatcher]::Start(0,0,'synthetic')
    Wait-PilotSample { [Fixture]::Tiles -ge 2 }
    [DesktopPilotWatcher]::ObserveClick(300,330)
    Wait-PilotSample { [Fixture]::ClickTiles -gt 0 }
    $before = [Fixture]::Frames
    $tilesBefore = [Fixture]::Tiles
    Start-Sleep -Milliseconds 1000
    $idle = [Fixture]::Frames - $before
    if ($idle -lt 1 -or $idle -gt 6 -or [Fixture]::Tiles -le $tilesBefore) { throw 'No idle sampling' }
    $generation = [DesktopPilotWatcher]::Generation
    [Fixture]::Changed = $true
    Wait-PilotSample { [DesktopPilotWatcher]::Generation -gt $generation }
    if (-not [DesktopPilotWatcher]::WaitForNextCapture(2000)) { throw 'Fresh observation failed' }
    $before = [Fixture]::Frames
    Start-Sleep -Milliseconds 1000
    $active = [Fixture]::Frames - $before
    if ($active -le $idle) { throw 'Activity did not wake the watcher' }
} finally { [DesktopPilotWatcher]::Stop() }
$before = [Fixture]::Frames
Start-Sleep -Milliseconds 300
if ([Fixture]::Frames -ne $before -or [DesktopPilotWatcher]::Generation -ne 0) { throw 'Captured after stop' }
"Exclusive access, synthetic capture and shutdown OK. Frames in 1s: idle=$idle active=$active"
