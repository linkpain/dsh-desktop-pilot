# Windows integration fixture. Only the editor and test folder item area are
# eligible. No desktop capture, user profile browsing or physical input.
param([ValidateSet('notepad','explorer','browser')][string]$App, [string]$WorkDir, [switch]$ReadOnlyNote)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing
Add-Type -ReferencedAssemblies System.Drawing,System.Windows.Forms -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
// The test note has no keyboard focus and no writable field. It lives
// on its own UI thread and cannot attach to a user's editor session.
public sealed class PilotNote : System.Windows.Forms.Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override System.Windows.Forms.CreateParams CreateParams {
        get { var c = base.CreateParams; c.ExStyle |= 0x08000000; return c; }
    }
    private static PilotNote note;
    private static readonly System.Threading.ManualResetEvent ready = new System.Threading.ManualResetEvent(false);
    public static IntPtr Open(string label, string text) {
        IntPtr hwnd = IntPtr.Zero;
        var t = new System.Threading.Thread(() => {
            note = new PilotNote {Text=label, Width=720, Height=260, ShowInTaskbar=false,
                StartPosition=System.Windows.Forms.FormStartPosition.Manual, Left=60, Top=60};
            note.Controls.Add(new System.Windows.Forms.TextBox {
                Name="ticket", Text=text, ReadOnly=true, TabStop=false, Multiline=true,
                BackColor=Color.White, ForeColor=Color.Black, Font=new Font("Segoe UI",18),
                Dock=System.Windows.Forms.DockStyle.Fill});
            note.Shown += (s,e) => { hwnd=note.Handle; ready.Set(); };
            System.Windows.Forms.Application.Run(note);
        });
        t.IsBackground=true;
        t.SetApartmentState(System.Threading.ApartmentState.STA);
        t.Start();
        if (!ready.WaitOne(8000)) throw new TimeoutException();
        return hwnd;
    }
    public static Rectangle Check(long hwnd, string expected, string file) {
        return (Rectangle)note.Invoke(new Func<Rectangle>(() => {
            var field = (System.Windows.Forms.TextBox)note.Controls[0];
            if (note.Handle.ToInt64()!=hwnd || !field.ReadOnly || field.Text!=expected ||
                !field.Visible || !note.Visible) throw new InvalidOperationException("Synthetic note changed");
            var area = field.RectangleToScreen(field.ClientRectangle);
            area.Width=Math.Min(area.Width,640);
            area.Height=Math.Min(area.Height,160);
            if (!String.IsNullOrEmpty(file)) using(var bitmap=new Bitmap(area.Width,area.Height)) {
                field.DrawToBitmap(bitmap,new Rectangle(0,0,area.Width,area.Height));
                bitmap.Save(file,ImageFormat.Png);
            }
            return area;
        }));
    }
    public static void Finish() {
        if(note != null && note.IsHandleCreated) note.BeginInvoke(new Action(note.Close));
    }
}
public static class PilotTestCapture {
    delegate bool EnumProc(IntPtr w,IntPtr extra);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc proc,IntPtr extra);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w,out int id);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr w,System.Text.StringBuilder sb,int length);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr w,int mode);
    public static long Ticket(int pid,string label) {
        long handle=0;
        EnumWindows(delegate(IntPtr w,IntPtr extra) {
            int id;
            GetWindowThreadProcessId(w,out id);
            if (id!=pid) return true;
            var title=new System.Text.StringBuilder(256);
            GetWindowText(w,title,256);
            if (!title.ToString().Contains(label)) return true;
            handle=w.ToInt64();
            return false;
        },IntPtr.Zero);
        return handle;
    }
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr w,IntPtr dc,int flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w,out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
    [StructLayout(LayoutKind.Sequential)] struct Rect {public int x,y,right,bottom;}
    public static void Save(IntPtr w,int x,int y,int width,int height,string path) {
        Rect r;
        if(!GetWindowRect(w,out r) || width<10 || height<10 || x<r.x || y<r.y ||
            x+width>r.right || y+height>r.bottom || r.right-r.x>8192 || r.bottom-r.y>8192)
            throw new InvalidOperationException("TEST_REGION_INVALID");
        using(var b = new Bitmap(r.right-r.x,r.bottom-r.y,PixelFormat.Format24bppRgb)){
            using(var g = Graphics.FromImage(b)){
                var dc = g.GetHdc();
                try { if(!PrintWindow(w,dc,2)) throw new InvalidOperationException("PRINT_FAILED"); }
                finally {g.ReleaseHdc(dc);}
            }
            using(var crop=b.Clone(new Rectangle(x-r.x,y-r.y,width,height),PixelFormat.Format24bppRgb)){
                crop.Save(path,ImageFormat.Png);
            }
        }
    }
}
'@
[void][PilotTestCapture]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
$source = Join-Path $PSScriptRoot '..\native\DesktopPilotHelper.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
foreach ($fn in $ast.FindAll({param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst]}, $false)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
$script:sensitiveApps = @()
$base = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\.tmp\'))
$WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path
if ((Split-Path $WorkDir -Parent) -ne $base.TrimEnd('\') -or (Split-Path $WorkDir -Leaf) -notmatch '^pilot-accept-[a-f0-9]{16}$') { throw 'Invalid fixture' }
$label = 'PilotTicket-' + (Split-Path $WorkDir -Leaf).Substring(13)
$note = Join-Path $WorkDir ($label + '.txt')
$folder = Join-Path $WorkDir 'Tickets'
$receipt = [IO.File]::ReadAllText($note)
if ($receipt -cnotmatch '^Ticket: DP-[0-9]{4}$') { throw 'Invalid ticket' }
function Check-Folder {
    $names = @(Get-ChildItem -Force -LiteralPath $folder)
    if ($names.Count -ne 3 -or @($names | Where-Object { $_.PSIsContainer -or $_.Name -cnotmatch '^DP-[0-9]{4}\.txt$' }).Count) { throw 'Unexpected files' }
}
function Find-Type($Parent, $Type) {
    $cond = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,$Type)
    return $Parent.FindAll([System.Windows.Automation.TreeScope]::Descendants,$cond)
}
function Get-NoteContent {
    if ($script:notepad.HasExited -or [PilotTestCapture]::Ticket($script:notepad.Id,$label) -ne $script:hwnd) { throw 'Editor closed' }
    $parts = @(Find-Type $script:root ([System.Windows.Automation.ControlType]::Document))
    if (-not $parts.Count) { $parts = @(Find-Type $script:root ([System.Windows.Automation.ControlType]::Edit)) }
    foreach ($part in $parts) {
        $pattern = $null
        if ((-not $part.Current.IsOffscreen) -and $part.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)) {
            $text = $pattern.DocumentRange.GetText(90).TrimEnd([char]13,[char]10)
            if ($text -ceq $receipt) { return $part }
        }
    }
    throw 'No matching test document'
}
function Get-FolderWindow {
    foreach ($item in $shell.Windows()) {
        if ($item.FullName -like '*\explorer.exe' -and $item.LocationURL -and ([uri]$item.LocationURL).LocalPath -eq $folder) { return $item }
    }
}
function Start-Web {
    $ready = Join-Path $WorkDir 'ready'
    $sourceFile = Join-Path $PSScriptRoot 'check-browser.ps1'
    $script:child = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList @(
        '-NoProfile','-STA','-ExecutionPolicy','RemoteSigned','-File',('"'+$sourceFile+'"'),'-Fixture','-Capture',
        '-WorkDir',('"'+$WorkDir+'"')) -RedirectStandardError (Join-Path $WorkDir 'error.log')
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while (-not (Test-Path $ready) -and -not $child.HasExited -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    if (-not (Test-Path $ready)) { throw 'No test window' }
    $script:hwnd = [long][IO.File]::ReadAllText($ready)
}
function Read-Web {
    if ($child.HasExited -or $root.Current.ProcessId -ne $child.Id) { throw 'Browser changed' }
    $deadline = [DateTime]::UtcNow.AddSeconds(6)
    do {
        $script:root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$hwnd)
        if ($child.HasExited -or $root.Current.ProcessId -ne $child.Id) { throw 'Browser changed' }
        $doc = Find-VisibleUiRole $root ([System.Windows.Automation.ControlType]::Document)
        $b = Get-UiBounds $doc
        if ($b -and $b.width -gt 0 -and $b.height -gt 0) { break }
        Start-Sleep -Milliseconds 120
    } while ([DateTime]::UtcNow -lt $deadline)
    if (-not $b -or $b.width -le 0 -or $b.height -le 0) { throw 'No test page' }
    $script:bounds = [Drawing.Rectangle]::new($b.x,$b.y,$b.width,$b.height)
    $page = Get-UiScope $bounds $window $root
    $script:dialog = $page.dialog
    foreach ($it in @(Get-ControlCandidates $bounds $page)) {
        $id = $it.element.automationId
        if ($id -notin @('recipient','notify','openModal','cancel','accept')) { continue }
        $cond = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::AutomationIdProperty,$id)
        $el = $page.root.FindFirst([System.Windows.Automation.TreeScope]::Descendants,$cond)
        if (($el.GetRuntimeId() -join '.') -ne $it.element.runtimeId) { throw 'Target changed' }
        $script:items += @{ node=$el; info=$it.element }
    }
}
function Save-Web {
    $key = [Guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText((Join-Path $WorkDir 'want'),$key)
    $ready = Join-Path $WorkDir 'captured'
    for ($i=0;$i -lt 100;$i++) {
        Start-Sleep -Milliseconds 60
        # The WebView timer may still hold the completion file open.
        try {
            if ((Test-Path $ready) -and [IO.File]::ReadAllText($ready) -ceq $key) { return }
        } catch [IO.IOException] { continue }
    }
    throw 'No browser frame'
}
function Read-Targets {
    $script:items = @()
    if ($App -eq 'notepad') {
        if ($ReadOnlyNote) {
            $script:bounds = [PilotNote]::Check($hwnd,$receipt,$null)
            return
        }
        $el = Get-NoteContent
        $b = Get-UiBounds $el
        $script:bounds = [Drawing.Rectangle]::new($b.x,$b.y,[Math]::Min(640,$b.width),[Math]::Min(160,$b.height))
    } elseif ($App -eq 'explorer') {
        Check-Folder
        if ((Get-FolderWindow).HWND -ne $hwnd) { throw 'Folder changed' }
        $elements = @(Find-Type $script:root ([System.Windows.Automation.ControlType]::ListItem) | Where-Object {
            (-not $_.Current.IsOffscreen) -and $_.Current.Name -cmatch '^DP-[0-9]{4}(\.txt)?$'
        })
        if ($elements.Count -ne 3) { throw "Unexpected item count $($elements.Count)" }
        $allowed = @(Get-ChildItem -LiteralPath $folder -File | ForEach-Object { $_.BaseName })
        foreach ($el in $elements) {
            if ($el.Current.Name.Replace('.txt','') -cnotin $allowed) { throw 'Unexpected filename' }
            $info = Get-UiInfo $el
            $script:items += @{ node = $el; info = $info }
            $b = $info.bounds
            $rect = [Drawing.Rectangle]::new($b.x,$b.y,[Math]::Min(210,$b.width),$b.height)
            if ($script:items.Count -eq 1) { $script:bounds = $rect }
            else { $script:bounds = [Drawing.Rectangle]::Union($script:bounds, $rect) }
        }
        if ($bounds.Width -gt 210 -or $bounds.Height -gt 340) { throw 'Use a single column of test files' }
    } else {
        Read-Web
    }
}
function Start-Fixture {
    if ($App -eq 'notepad' -and $ReadOnlyNote) {
        $script:notepad = [Diagnostics.Process]::GetCurrentProcess()
        $script:hwnd = [PilotNote]::Open($label,$receipt).ToInt64()
    } elseif ($App -eq 'notepad') {
        if (@(Get-Process -Name Notepad -ErrorAction SilentlyContinue | Where-Object { [PilotTestCapture]::Ticket($_.Id,$label) }).Count) { throw 'Notepad already in use' }
        $script:notepad = Start-Process -FilePath 'notepad.exe' -ArgumentList ('"'+$note+'"') -WindowStyle Hidden -PassThru
        for($i=0;$i -lt 55;$i++) {
            Start-Sleep -Milliseconds 180
            $found = @(Get-Process -Name Notepad -ErrorAction SilentlyContinue | Where-Object { [PilotTestCapture]::Ticket($_.Id,$label) })
            if ($found.Count -eq 1) { $script:notepad = $found[0]; break }
        }
        $script:hwnd = [PilotTestCapture]::Ticket($script:notepad.Id,$label)
    } elseif ($App -eq 'explorer') {
        Check-Folder
        $script:shell = New-Object -ComObject Shell.Application
        if (Get-FolderWindow) { throw 'Test folder already open' }
        Start-Process -FilePath 'explorer.exe' -ArgumentList ('/n,"'+$folder+'"') -WindowStyle Hidden
        for($i=0;$i -lt 65;$i++) {
            Start-Sleep -Milliseconds 180
            $script:explorer = Get-FolderWindow
            if ($null -ne $script:explorer) { break }
        }
        $script:hwnd = [long]$script:explorer.HWND
    } else {
        Start-Web
    }
    if (-not $script:hwnd) { throw "No dedicated $App window" }
    if ($App -ne 'browser' -and -not $ReadOnlyNote) { [void][PilotTestCapture]::ShowWindowAsync([IntPtr]$hwnd,4) }
    Start-Sleep -Milliseconds 400
    $script:root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$script:hwnd)
    $script:window = @{ hwnd=$script:hwnd; process=$App; title='Pilot fixture'; className='fixture' }
    Start-Sleep -Milliseconds 850
    # The document provider can appear later than its window. Never
    # replay input or model calls, or relax the exact receipt check.
    for ($attempt=0; $attempt -lt 5; $attempt++) {
        try { Read-Targets; break }
        catch {
            if ($App -ne 'notepad' -or $_.Exception.Message -ne 'No matching test document' -or $attempt -eq 4) { throw }
            Start-Sleep -Milliseconds 350
        }
    }
}
function Close-Ticket {
    $null = Get-NoteContent
    $tabs = @(Find-Type $root ([System.Windows.Automation.ControlType]::TabItem))
    if (-not $tabs.Count -and $root.Current.ClassName -eq 'Notepad' -and
        $script:notepad.Path -like '*\System32\notepad.exe') { [void]$script:notepad.CloseMainWindow(); return }
    foreach ($tab in $tabs) {
        if (-not $tab.Current.Name.Contains($label)) { continue }
        $selected = $null
        if (-not $tab.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$selected) -or
            (-not $selected.Current.IsSelected)) { continue }
        $buttons = @(Find-Type $tab ([System.Windows.Automation.ControlType]::Button) | Where-Object { $_.Current.AutomationId -eq 'CloseButton' })
        if ($buttons.Count -ne 1) { continue }
        $invoke = $null
        if ($buttons[0].TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern,[ref]$invoke)) {
            $null = Get-NoteContent
            $invoke.Invoke()
            return
        }
    }
    throw 'Test tab close unavailable'
}
function Close-Fixture {
    if ($App -eq 'browser') {
        [IO.File]::WriteAllText((Join-Path $WorkDir 'done'),'1')
    } elseif ($App -eq 'explorer' -and $script:explorer -and $hwnd -and (Get-FolderWindow).HWND -eq $hwnd) {
        if (@(Find-Type $root ([System.Windows.Automation.ControlType]::TabItem)).Count -le 1) { $script:explorer.Quit() }
    } elseif ($App -eq 'notepad' -and $script:notepad -and $hwnd -and (-not $script:notepad.HasExited)) {
        if ($ReadOnlyNote) { [PilotNote]::Finish(); return }
        try { Close-Ticket } catch { [Console]::Error.WriteLine('Could not close the test tab') }
    }
}
function Save-TestImage {
    Read-Targets
    $region = $bounds
    $file = Join-Path $WorkDir ($App+'.png')
    if ($App -eq 'browser') { Save-Web $file }
    elseif ($App -eq 'notepad' -and $ReadOnlyNote) {
        if (-not $region.Equals([PilotNote]::Check($hwnd,$receipt,$file))) { throw 'Test note moved' }
    }
    else {
        [PilotTestCapture]::Save([IntPtr]$hwnd,$bounds.X,$bounds.Y,$bounds.Width,$bounds.Height,$file)
        Read-Targets
        if (-not $region.Equals($bounds)) { throw 'Fixture moved' }
    }
    return $file
}

# Replace OS-wide point and focus lookup by the dedicated fixture's controls.
# The same native target reference, click and read-back routines still run.
function Get-UiElementAtPoint { return $script:hit.node }
function Get-BackgroundTextTarget { return $script:lastBackgroundElement }
function Public-Target($item) {
    $info = $item.info.Clone()
    if ($App -eq 'explorer') {
        $pattern = $null
        if ($item.node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)) {
            $info.checkedState = [bool]$pattern.Current.IsSelected
        }
    }
    $b = $info.bounds.Clone()
    $b.width = [Math]::Min($b.width,$bounds.Right-$b.x)
    $info.bounds = $b
    return @{ ok=$true; window=$window; element=$info }
}
function Read-Hit($req) {
    Read-Targets
    if ($dialog -or $App -eq 'notepad') { throw 'Read-only view' }
    if ($req.backgroundText -or $req.cmd -eq 'type') {
        $found = @($items | Where-Object { $_.info.automationId -ceq 'recipient' -and
            $_.info.runtimeId -eq (Get-UiInfo $script:lastBackgroundElement).runtimeId })
    } else {
        $x = $bounds.X + $req.x
        $y = $bounds.Y + $req.y
        if (-not $bounds.Contains([int]$x,[int]$y)) { throw 'Outside frame' }
        $found = @($items | Where-Object {
            $b = $_.info.bounds
            $x -ge $b.x -and $y -ge $b.y -and $x -lt ($b.x+$b.width) -and $y -lt ($b.y+$b.height)
        })
    }
    if ($found.Count -ne 1) { throw 'Ambiguous fixture target' }
    $script:hit = $found[0]
    if ($App -eq 'browser' -and $hit.info.automationId -notin @('recipient','notify','openModal')) { throw 'Blocked control' }
    if ($App -eq 'explorer') {
        $pattern = $null
        if (-not $hit.node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern,[ref]$pattern)) { throw 'Selection unavailable' }
    }
}
function Dispatch-Test($req) {
    switch ($req.cmd) {
        'ping' { return @{ ok=$true; screen=@{ width=$bounds.Width; height=$bounds.Height } } }
        'observe' {
            $null = Save-TestImage
            return @{ ok=$true; width=$bounds.Width; height=$bounds.Height; hwnd=$hwnd; dialog=$dialog
                origin=@{ x=$bounds.X; y=$bounds.Y }; controls=@(foreach ($it in $items) { Public-Target $it }) }
        }
        'window.current' { Read-Targets; return @{ ok=$true; hwnd=$hwnd; dialog=$dialog } }
        'uia.info' {
            Read-Hit $req
            $result = Public-Target $hit
            $kind = if ($req.backgroundText) { 'type' } else { 'click' }
            $result.targetRef = Save-UiTarget $hit.info $kind
            return $result
        }
        'click' {
            if ($req.mode -ne 'background' -or $req.button -ne 'left' -or $req.count -ne 1) { throw 'Single background click only' }
            Read-Hit $req
            return Invoke-BackgroundClick ($bounds.X+$req.x) ($bounds.Y+$req.y) 'left' 1 $req.targetRef ([string]$req.expectedToggle) ([bool]$req.selectOnly)
        }
        'type' {
            if ($App -ne 'browser' -or $req.mode -ne 'background' -or $req.text -cne $receipt.Substring(8)) { throw 'Blocked input' }
            Read-Hit $req
            return Type-Background $req.text $req.targetRef
        }
        'outcome' {
            Read-Targets
            if ($App -eq 'browser') {
                $state = [IO.File]::ReadAllText((Join-Path $WorkDir 'status.json')) | ConvertFrom-Json
                return @{ ok=$true; state=$state }
            }
            if ($App -eq 'explorer') {
                $selected = @($explorer.Document.SelectedItems() | ForEach-Object { [IO.Path]::GetFileName($_.Path) })
                return @{ ok=$true; selected=$selected }
            }
            return @{ ok=$true }
        }
        default { throw 'Unsupported command' }
    }
}
try {
    Start-Fixture
    while ($null -ne ($line = [Console]::ReadLine())) {
        $req = ConvertFrom-Json $line
        if ($req.cmd -eq 'close') { break }
        try { $reply = Dispatch-Test $req }
        catch { $reply = @{ ok=$false; error=$_.Exception.Message } }
        $reply.id = $req.id
        Write-Reply $reply
    }
} finally { Close-Fixture }
