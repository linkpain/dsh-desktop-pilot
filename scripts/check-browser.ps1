# Windows-only integration checks for the offline browser page. This file
# never opens the user's browser, reads screen pixels or sends physical input.
param([ValidateSet('WebView2','Chrome','Edge')][string]$Browser='WebView2', [switch]$Fixture, [switch]$Capture, [string]$SdkDir, [string]$WorkDir, [double]$Zoom = 1)
$ErrorActionPreference = 'Stop'
if (-not $SdkDir) { $SdkDir = Join-Path $PSScriptRoot '..\.tmp\webview2-1.0.2903.40' }
if ($Browser -eq 'WebView2') { $SdkDir = (Resolve-Path $SdkDir).Path }
if ($Fixture) {
    $env:PATH = $SdkDir + ';' + $env:PATH
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $WorkDir 'profile'
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility=complete --disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-background-networking --disable-component-update --no-first-run'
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
    if ($Browser -ne 'WebView2') {
        $exe = if ($Browser -eq 'Chrome') { "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" }
               else { "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" }
        $marker = 'pilot-' + [guid]::NewGuid().ToString('N')
        $url = ([uri](Resolve-Path (Join-Path $PSScriptRoot 'browser-fixture.html')).Path).AbsoluteUri + '#' + $marker
        $profile = Join-Path $WorkDir 'profile'
        $flags = @('--no-first-run','--no-default-browser-check','--disable-background-networking',
            '--disable-sync','--disable-component-update','--disable-extensions','--force-renderer-accessibility',
            '--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling',
            '--disable-features=msEdgeFirstRunExperience,msEdgeWelcomePage,CalculateNativeWinOcclusion',
            '--window-size=1080,920',('--user-data-dir="'+$profile+'"'),('--app="'+$url+'"'))
        $child = Start-Process -FilePath $exe -ArgumentList $flags -WindowStyle Hidden -PassThru
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class PilotBrowserWindow {
    delegate bool Callback(IntPtr h, IntPtr t);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback f,IntPtr t);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int p);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder b,int n);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w,int mode);
    public static long Find(int pid, string marker) {
        long result=0;
        EnumWindows(delegate(IntPtr h,IntPtr t) {
            int id;
            GetWindowThreadProcessId(h,out id);
            if(id!=pid) return true;
            var b=new StringBuilder(1024);
            GetWindowText(h,b,1024);
            if(!b.ToString().Contains(marker))return true;
            result=h.ToInt64();
            return false;
        },IntPtr.Zero);
        return result;
    }
}
'@
        for ($i=0;$i -lt 100;$i++) {
            if ($child.HasExited) { throw 'Test browser exited' }
            $hwnd = [PilotBrowserWindow]::Find($child.Id,$marker)
            if ($hwnd) { break }
            Start-Sleep -Milliseconds 140
        }
        if (-not $hwnd) { throw 'No dedicated test browser window' }
        [void][PilotBrowserWindow]::ShowWindowAsync([IntPtr]$hwnd,4)
        # The renderer tree may not have attached when the initial title appears.
        Start-Sleep -Milliseconds 900
    } else {
    $child = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile','-STA','-ExecutionPolicy','RemoteSigned','-File',('"'+$PSCommandPath+'"'),'-Fixture',
        '-Zoom',$Zoom,'-SdkDir',('"'+$SdkDir+'"'),'-WorkDir',('"'+$WorkDir+'"')) -RedirectStandardError (Join-Path $WorkDir 'error.log')
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while (-not (Test-Path $ready) -and -not $child.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    if (-not (Test-Path $ready)) { Get-Content -LiteralPath (Join-Path $WorkDir 'error.log') -TotalCount 7; throw 'No test window' }
    $hwnd = [long][IO.File]::ReadAllText($ready)
    }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
    if ($root.Current.ProcessId -ne $child.Id) { throw 'Unexpected browser fixture' }
    Start-Sleep -Milliseconds 700
    # Use only the private WebView. Its invisible HWND cannot be hit-tested
    # through the desktop, so substitute the point lookup at this boundary.
    function Get-UiElementAtPoint { return $script:fixtureElement }
    $window = @{ hwnd = $hwnd; title = 'Local fixture'; process = 'pilot-fixture'; className = 'Test' }
    $screen = [System.Drawing.Rectangle]::new(-4000,-4000,12000,12000)
    function Read-Page {
        if ($Browser -ne 'WebView2' -and ($child.HasExited -or $root.Current.Name -notlike ('*'+$marker+'*'))) { throw 'Browser fixture changed' }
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
            if ($Browser -eq 'WebView2') {
                try { $status = [IO.File]::ReadAllText((Join-Path $WorkDir 'status.json')) | ConvertFrom-Json } catch { continue }
            } else {
                if ($root.Current.Name -notmatch ($marker+' ([a-zA-Z0-9+/=]+) END')) { continue }
                $encoded = [Text.Encoding]::ASCII.GetString([Convert]::FromBase64String($Matches[1]))
                $status = [uri]::UnescapeDataString($encoded) | ConvertFrom-Json
            }
            if ($status.outside) { throw 'Clicked outside the dialog' }
            $ok = $true
            foreach ($key in $expected.Keys) { if ($expected[$key] -cne $status.$key) { $ok = $false; break } }
            if ($ok) { return }
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "Unexpected page state for $key"
    }
    function Find-Target([string]$Name) {
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        do {
            if ($Browser -ne 'WebView2') {
                $script:root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
                if ($script:root.Current.ProcessId -ne $child.Id) { throw 'Unexpected browser process' }
            }
            Read-Page
            $found = @($script:controls | Where-Object { $_.element.automationId -ceq $Name })
            if ($found.Count -eq 1) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($found.Count -ne 1) { throw "Missing or ambiguous: $Name, scope $($script:page.root.Current.ControlType.ProgrammaticName), found $($script:controls.element.automationId -join ',')" }
        if ($Name -in @('cancel','accept','details','return')) {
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
    Press-Target 'openModal'
    Check-Page @{ modal=$true; opened=7 }
    [void](Find-Target 'details')
    $outer = $script:page.dialog.id
    Press-Target 'details'
    Check-Page @{ inner=$true; modal=$true }
    [void](Find-Target 'return')
    if ($outer -eq $script:page.dialog.id -or 'accept' -in $script:controls.element.automationId) { throw 'Underlying dialog exposed' }
    $passed++
    Press-Target 'return'
    Check-Page @{ inner=$false; modal=$true }
    Press-Target 'cancel'
    Check-Page @{ modal=$false; cancelled=4 }
    $passed++
    # Keep a local snapshot from before the page replaces a same-name row.
    $prior = Find-Target 'reused'
    Press-Target 'refreshList'
    Check-Page @{ rendered=1 }
    # The page event can lead the accessibility tree. Require an observed
    # identity change, then prove the old reference cannot select the new row.
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    do {
        $replacement = Find-Target 'reused'
        if ($replacement.runtimeId -and $replacement.runtimeId -cne $prior.runtimeId) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ((-not $replacement.runtimeId) -or $replacement.runtimeId -ceq $prior.runtimeId) {
        throw 'Accessibility tree did not expose the replacement'
    }
    $stale = Save-UiTarget $prior 'click'
    $attempt = Invoke-BackgroundClick ($prior.bounds.x+3) ($prior.bounds.y+3) 'left' 1 $stale
    if ($attempt.ok -or $attempt.error -ne 'UIA_TARGET_CHANGED') { throw "Stale target guard failed (ok=$($attempt.ok), error=$($attempt.error))" }
    $passed++
    Press-Target 'reused'
    Check-Page @{ selected=1; wrong=0 }
    $passed++
    [void](Find-Target 'row1')
    if ('row60' -in $script:controls.element.automationId) { throw 'Offscreen button included' }
    for ($i = 0; $i -lt 36; $i++) {
        # Edge may briefly expose no rows while the scroll settles. Only
        # re-read the scoped list here. Never repeat a dispatched scroll.
        $rowDeadline = [DateTime]::UtcNow.AddSeconds(5)
        do {
            $rows = @($script:controls.element.automationId | Where-Object { $_ -cmatch '^row[0-9]+$' })
            if ($rows.Count) { break }
            Start-Sleep -Milliseconds 100
            Read-Page
        } while ([DateTime]::UtcNow -lt $rowDeadline)
        if (-not $rows.Count) { throw "No visible practice rows at step $i" }
        if ('row60' -in $rows) { break }
        $row = $rows[[Math]::Floor($rows.Count / 2)]
        $first = Find-Target $row
        $result = Scroll-Background $first.bounds.x $first.bounds.y -5 $true
        if (($result.verified -ne 'scrolled') -or (-not $result.ok)) { throw "Scroll failed at step $i, error $($result.error)" }
        Start-Sleep -Milliseconds 100
        Read-Page
        if ('row60' -in $script:controls.element.automationId) { break }
    }
    Press-Target 'row60'
    Check-Page @{ wrong = 0; last = 1; opened = 7; accepted = 3; cancelled = 4; selected = 1; changed = 3; outside = 0 }
    $passed++
    Write-Output "$Browser zoom=$Zoom checks=$passed/17 duplicate=0 outside=0 elapsedMs=$($clock.ElapsedMilliseconds)"
} finally {
    [IO.File]::WriteAllText((Join-Path $WorkDir 'done'),'1')
    if ($child -and (-not $child.HasExited)) {
        if ($Browser -eq 'WebView2') {
            if (-not $child.WaitForExit(4000)) { $child.Kill(); $child.WaitForExit() }
        } elseif ($hwnd -and [PilotBrowserWindow]::Find($child.Id,$marker) -eq $hwnd) {
            $pattern = $root.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
            $pattern.Close()
        } elseif ($profile -and $child.Path -eq $exe) {
            [void]$child.CloseMainWindow()
        }
    }
}
