# Optional test dependency only. Production and npm packages do not use this SDK.
param([string]$SdkDir = (Join-Path $PSScriptRoot '..\.tmp\webview2-1.0.2903.40'))
$ErrorActionPreference = 'Stop'
[void][IO.Directory]::CreateDirectory($SdkDir)
$package = Join-Path $SdkDir 'sdk.zip'
if (-not (Test-Path -LiteralPath $package)) {
    $url = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg'
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $package -TimeoutSec 90
}
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $package).Hash -ne 'EF128016DD1E51C59178C827ED5B8AA3322C57AFA8675D930F8109505542AD74') {
    throw 'Unexpected WebView2 SDK checksum.'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($path in @('lib/net462/Microsoft.Web.WebView2.Core.dll',
                         'lib/net462/Microsoft.Web.WebView2.WinForms.dll',
                         'runtimes/win-x64/native/WebView2Loader.dll')) {
        $entry = $zip.GetEntry($path)
        $dest = Join-Path $SdkDir $entry.Name
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
    }
} finally { $zip.Dispose() }
Write-Output 'WebView2 test dependencies ready.'
