# Build from the standalone worktree using Windows PowerShell 5.1 or PowerShell 7.
param([string]$NodePath = (Get-Command node.exe).Source)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path $PSScriptRoot -Parent)
$source = (Get-Location).Path
$cache = Join-Path $source '.tmp\node-24.19.0'
$dist = Join-Path $source 'dist'
New-Item -ItemType Directory -Force -Path $cache,$dist | Out-Null
$notice = Join-Path $cache 'LICENSE'
if ((Get-FileHash -LiteralPath $NodePath).Hash -ne '3602F2BB1A10F2CBAB4C36886218A33C1AB3DB87290E73B033C46C77147D0237') {
    throw 'Need the official Node 24.19.0 win-x64/node.exe. Pass -NodePath with its full path.'
}
if (!(Test-Path -LiteralPath $notice)) {
    Invoke-WebRequest -UseBasicParsing 'https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE' -OutFile $notice
}
if ((Get-FileHash -LiteralPath $notice).Hash -ne '148EACF7863EF4329224A29398623077200A27194AA075569FAF4A0A85566CA5') {
    throw 'Node license verification failed'
}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $cache 'payload.zip'
$stream = [IO.File]::Create($zip)
$pack = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
try {
    $list = @('package.json','standalone/worker.mjs','native/DesktopPilotHelper.ps1','native/DesktopPilotDisplay.cs','lib/helper-client.js','lib/protocol.js')
    $list += 'lib/v2/provider-presets.json'
    $list += @('service','gemini-live','tools','prompt') | ForEach-Object { "lib/v2/realtime/$_.js" }
    $list += @('lib/v2/audio.js','lib/v2/ws-client.js','lib/v2/realtime/openai-realtime.js','lib/v2/realtime/provider-base.js')
    $list += @('actions','task-history','stages','recovery','task-memory','intent','compatible','dsh-models','engine','model-catalog','model-protocols','perception','planning','prompt','safety','settings','streaming','vision-probe') | ForEach-Object { "lib/v2/$_.js" }
    foreach ($name in $list) {
        [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($pack, (Join-Path $source $name),$name) | Out-Null
    }
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($pack,$NodePath,'node.exe') | Out-Null
} finally { $pack.Dispose();$stream.Dispose() }

$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $fx 'csc.exe'
$version = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
$out = Join-Path $dist "DesktopPilot-$version-win-x64.exe"
Add-Type -AssemblyName System.Drawing
$icon = Join-Path $cache 'pilot.ico'
$img = [Drawing.Bitmap]::new(128,128)
$g = [Drawing.Graphics]::FromImage($img)
$g.SmoothingMode = 'AntiAlias'
$blue = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(35,91,199))
$g.FillEllipse($blue, 2,2,124,124)
$points = [Drawing.Point[]]@([Drawing.Point]::new(30,30),[Drawing.Point]::new(103,61),
 [Drawing.Point]::new(71,71),[Drawing.Point]::new(61,103))
$g.FillPolygon([Drawing.Brushes]::White,$points)
$png = [IO.MemoryStream]::new()
$img.Save($png,[Drawing.Imaging.ImageFormat]::Png)
$writer = [IO.BinaryWriter]::new([IO.File]::Create($icon))
try {
    $writer.Write([byte[]]@(0,0,1,0,1,0,128,128,0,0,1,0,32,0))
    $writer.Write([int]$png.Length);$writer.Write([int]22);$writer.Write($png.ToArray())
} finally { $writer.Dispose();$png.Dispose();$blue.Dispose();$g.Dispose();$img.Dispose() }
$opts = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',"/out:$out",
  '/r:System.Drawing.dll','/r:System.Web.Extensions.dll','/r:System.Xaml.dll','/r:System.Security.dll','/r:System.IO.Compression.dll',
  "/r:$fx\WPF\WindowsBase.dll","/r:$fx\WPF\PresentationFramework.dll","/r:$fx\WPF\PresentationCore.dll","/r:$fx\WPF\System.Speech.dll",
  "/resource:$zip,payload","/resource:$notice,NODE_LICENSE",'/resource:LICENSE,MIT',
  '/resource:lib\v2\provider-presets.json,presets',
  '/resource:standalone\Main.xaml,Main.xaml','/resource:standalone\Monitor.xaml,Monitor.xaml')
& $compiler @opts "/win32icon:$icon" standalone\Runtime.cs standalone\Speech.cs standalone\Pilot.cs native\DesktopPilotDisplay.cs
if ($LASTEXITCODE -ne 0) {throw 'Compilation failed'}
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $out).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$out.sha256" -Value "$hash  $([IO.Path]::GetFileName($out))" -Encoding ascii
Write-Output "$out ($((Get-Item $out).Length) bytes)"
Write-Output "SHA256 $hash"
