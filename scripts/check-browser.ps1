# Windows-only integration checks for the offline browser page. This file
# never opens the user's browser, reads screen pixels or sends physical input.
param([switch]$Fixture, [switch]$Capture, [string]$SdkDir, [string]$WorkDir, [double]$Zoom = 1)
$ErrorActionPreference = 'Stop'
if (-not $SdkDir) { $SdkDir = Join-Path $PSScriptRoot '..\.tmp\webview2-1.0.2903.40' }
$SdkDir = (Resolve-Path $SdkDir).Path
if ($Fixture) {
    $env:PATH = $SdkDir + ';' + $env:PATH
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $WorkDir 'profile'
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility --disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-background-networking --disable-component-update --no-first-run'
    Add-Type -AssemblyName System.Windows.Forms,System.Drawing
    Add-Type -Path (Join-Path $SdkDir 'Microsoft.Web.WebView2.Core.dll')
    Add-Type -Path (Join-Path $SdkDir 'Microsoft.Web.WebView2.WinForms.dll')
    Add-Type -WarningAction SilentlyContinue -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System.Windows.Forms;
public class HiddenPilotForm : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
}
'@
    $form = New-Object HiddenPilotForm
    $form.Width = 960
    $form.Height = 880
    $form.ShowInTaskbar = $false
    $form.Opacity = 0
    $view = New-Object Microsoft.Web.WebView2.WinForms.WebView2
    $view.Dock = 'Fill'
    $form.Controls.Add($view)
    $html = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'browser-fixture.html'))
    $view.add_CoreWebView2InitializationCompleted({param($s,$e)
        if (-not $e.IsSuccess) { [Console]::Error.WriteLine($e.InitializationException.Message); $form.Close();return }
        $s.CoreWebView2.add_WebMessageReceived({param($sender,$eventArgs)
            [IO.File]::WriteAllText((Join-Path $WorkDir 'status.json'),$eventArgs.WebMessageAsJson)
        })
        $s.ZoomFactor = $Zoom
        $s.CoreWebView2.NavigateToString($html)
    })
    $view.add_NavigationCompleted({param($s,$e)
        if ($e.IsSuccess) {
            [IO.File]::WriteAllText((Join-Path $WorkDir 'ready'),[string]$form.Handle.ToInt64())
        }
    })
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = 200
    $timer.Add_Tick({ if ((Test-Path -LiteralPath (Join-Path $WorkDir 'done')) -or [DateTime]::UtcNow -gt $expiry) { $form.Close() } })
    $expiry = [DateTime]::UtcNow.AddSeconds(80)
    if ($Capture) {
        $expiry = [DateTime]::UtcNow.AddMinutes(5)
        $want = Join-Path $WorkDir 'want'
        $timer.Add_Tick({
            if ($script:pending) {
                if ($script:pending.IsCompleted) {
                    $script:stream.Dispose()
                    if ($script:pending.IsFaulted) { $form.Close(); return }
                    $script:pending = $null
                    [IO.File]::WriteAllText((Join-Path $WorkDir 'captured'),$script:last)
                }
            } elseif (Test-Path -LiteralPath $want) {
                try { $id = [IO.File]::ReadAllText($want) } catch { return }
                if ($id -and $id -ne $script:last) {
                    $script:last = $id
                    $script:stream = [IO.File]::Create((Join-Path $WorkDir 'browser.png'))
                    $script:pending = $view.CoreWebView2.CapturePreviewAsync(
                        [Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat]::Png,$script:stream)
                }
            }
        })
    }
    $timer.Start()
    $form.add_Shown({ [void]$view.EnsureCoreWebView2Async($null) })
    [System.Windows.Forms.Application]::Run($form)
    $view.Dispose()
    exit
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing
$source = Join-Path $PSScriptRoot '..\native\DesktopPilotHelper.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$functions = $ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst]}, $false)
foreach ($fn in $functions) { . ([scriptblock]::Create($fn.Extent.Text)) }
$script:sensitiveApps = @()
$WorkDir = Join-Path (Split-Path $SdkDir -Parent) ('pilot-web-'+[Guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $WorkDir)
$ready = Join-Path $WorkDir 'ready'
$child = $null
try {
    $child = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile','-STA','-ExecutionPolicy','RemoteSigned','-File',('"'+$PSCommandPath+'"'),'-Fixture',
        '-Zoom',$Zoom,'-SdkDir',('"'+$SdkDir+'"'),'-WorkDir',('"'+$WorkDir+'"')) -RedirectStandardError (Join-Path $WorkDir 'error.log')
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while (-not (Test-Path $ready) -and -not $child.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    if (-not (Test-Path $ready)) { Get-Content -LiteralPath (Join-Path $WorkDir 'error.log') -TotalCount 7; throw 'No test window' }
    $hwnd = [long][IO.File]::ReadAllText($ready)
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if ($root.Current.ProcessId -ne $child.Id) { throw 'Unexpected browser fixture' }
    Start-Sleep -Milliseconds 700
    # Use only the private WebView. Its invisible HWND cannot be hit-tested
    # through the desktop, so substitute the point lookup at this boundary.
    function Get-UiElementAtPoint { return $script:fixtureElement }
    $window = @{ hwnd = $hwnd; title = 'Local fixture'; process = 'pilot-fixture'; className = 'Test' }
    $screen = [System.Drawing.Rectangle]::new(-4000,-4000,12000,12000)
    function Read-Page {
        $script:page = Get-UiScope $screen $window $root
        $script:controls = @(Get-ControlCandidates $screen $script:page)
        if (('protected' -in $script:controls.element.automationId) -or ('disabled' -in $script:controls.element.automationId)) {
            throw 'Excluded field exposed'
        }
    }
    function Check-Page($expected) {
        $deadline = [DateTime]::UtcNow.AddSeconds(3)
        do {
            Start-Sleep -Milliseconds 90
            try { $status = [IO.File]::ReadAllText((Join-Path $WorkDir 'status.json')) | ConvertFrom-Json } catch { continue }
            if ($status.outside) { throw 'Clicked outside the dialog' }
            $ok = $true
            foreach ($key in $expected.Keys) { if ($expected[$key] -cne $status.$key) { $ok = $false; break } }
            if ($ok) { return }
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "Unexpected page state for $key"
    }
    function Find-Target([string]$Name) {
        $deadline = [DateTime]::UtcNow.AddSeconds(2)
        do {
            Read-Page
            $found = @($script:controls | Where-Object { $_.element.automationId -ceq $Name })
            if ($found.Count -eq 1) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($found.Count -ne 1) { throw "Missing or ambiguous: $Name, found $($script:controls.element.automationId -join ',')" }
        if ($Name -in @('cancel','accept')) {
            if ((-not $script:page.dialog) -or ('outside' -in $script:controls.element.automationId)) { throw 'Modal scope failed' }
        } elseif ($script:page.dialog -or (-not $script:page.document)) { throw 'Document scope failed' }
        $condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $Name)
        $script:fixtureElement = $script:page.root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        return $found[0].element
    }
    function Press-Target([string]$Name) {
        $info = Find-Target $Name
        if ($script:page.dialog -and (-not (Test-DialogMember $script:fixtureElement $script:page.dialog.id))) { throw 'Not in dialog' }
        $ref = Save-UiTarget $info 'click'
        $x = $info.bounds.x + [int]($info.bounds.width / 2)
        $y = $info.bounds.y + [int]($info.bounds.height / 2)
        $result = Invoke-BackgroundClick $x $y 'left' 1 $ref
        if (-not $result.ok) { throw "Click failed: $Name $($result.error)" }
        if (($Name -eq 'notify') -and (-not $result.verified)) { throw 'No toggle verification' }
    }
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $passed = 0
    for ($i = 1; $i -le 3; $i++) {
        Press-Target 'recipient'
        $value = ([string][char]0x6d4b) + [char]0x8bd5 + " Web $i"
        $ref = Save-UiTarget (Get-UiInfo (Get-BackgroundTextTarget)) 'type'
        $result = Type-Background $value $ref
        if ($result.verified -ne 'text-matched') { throw "Type failed $($result.error)" }
        Check-Page @{ recipient = $value }
        $passed++
        Press-Target 'notify'
        Check-Page @{ notify = [bool]($i % 2); changed = $i }
        $passed++
        Press-Target 'openModal'
        Check-Page @{ modal = $true; opened = (2 * $i - 1) }
        Press-Target 'cancel'
        Check-Page @{ modal = $false; cancelled = $i; accepted = ($i - 1) }
        $passed++
        Press-Target 'openModal'
        Check-Page @{ modal = $true; opened = (2 * $i) }
        Press-Target 'accept'
        Check-Page @{ modal = $false; accepted = $i; cancelled = $i }
        $passed++
    }
    [void](Find-Target 'row1')
    if ('row60' -in $script:controls.element.automationId) { throw 'Offscreen button included' }
    for ($i = 0; $i -lt 36; $i++) {
        $rows = @($script:controls.element.automationId | Where-Object { $_ -match '^row' })
        $row = $rows[[Math]::Floor($rows.Count / 2)]
        $first = Find-Target $row
        $result = Scroll-Background $first.bounds.x $first.bounds.y -5 $true
        if (($result.verified -ne 'scrolled') -or (-not $result.ok)) { throw "Scroll failed at step $i, error $($result.error)" }
        Start-Sleep -Milliseconds 100
        Read-Page
        if ('row60' -in $script:controls.element.automationId) { break }
    }
    Press-Target 'row60'
    Check-Page @{ wrong = 0; last = 1; opened = 6; accepted = 3; cancelled = 3; changed = 3; outside = 0 }
    $passed++
    Write-Output "WebView2 zoom=$Zoom checks=$passed/13 duplicate=0 outside=0 elapsedMs=$($clock.ElapsedMilliseconds)"
} finally {
    [IO.File]::WriteAllText((Join-Path $WorkDir 'done'),'1')
    if ($child -and (-not $child.HasExited) -and (-not $child.WaitForExit(4000))) { $child.Kill(); $child.WaitForExit() }
}
