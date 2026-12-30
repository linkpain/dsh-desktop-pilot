# Exercise the production UIA functions on a dedicated invisible WPF window.
# No screen capture, physical input, system focus or model service is needed.
param([switch]$Fixture)
$ErrorActionPreference = 'Stop'
if ($Fixture) {
    Add-Type -AssemblyName PresentationFramework
    $w = New-Object System.Windows.Window
    $w.ShowActivated = $false
    $w.ShowInTaskbar = $false
    $w.Opacity = 0
    $w.IsHitTestVisible = $false
    $w.Width = 320
    $w.Height = 320
    $stack = New-Object System.Windows.Controls.StackPanel
    $w.Content = $stack
    foreach ($name in @('Edit','Limited','Locked','Check','Choice','Details','Password')) {
        $kind = switch ($name) {
            'Check' { 'CheckBox' }
            'Choice' { 'RadioButton' }
            'Details' { 'Expander' }
            'Password' { 'PasswordBox' }
            default { 'TextBox' }
        }
        $item = New-Object ('System.Windows.Controls.' + $kind)
        [System.Windows.Automation.AutomationProperties]::SetAutomationId($item, $name)
        $item.Height = 32
        if ($name -eq 'Check') {
            $label = New-Object System.Windows.Controls.TextBlock
            $label.Text = 'Nested option'
            [System.Windows.Automation.AutomationProperties]::SetAutomationId($label, 'Caption')
            [System.Windows.Automation.AutomationProperties]::SetName($item, 'Nested option')
            $item.Content = $label
        }
        if ($name -eq 'Locked') { $item.IsReadOnly = $true }
        if ($name -eq 'Limited') {
            $item.Add_TextChanged({ param($sender,$eventArgs)
                if ($sender.Text.Length -gt 3) { $sender.Text = $sender.Text.Substring(0,3) }
            })
        }
        [void]$stack.Children.Add($item)
    }
    $tabs = New-Object System.Windows.Controls.TabControl
    foreach ($id in @('First','Second')) {
        $tab = New-Object System.Windows.Controls.TabItem
        $tab.Header = $id
        [System.Windows.Automation.AutomationProperties]::SetAutomationId($tab, $id)
        [void]$tabs.Items.Add($tab)
    }
    $tabs.SelectedIndex = 0
    [void]$stack.Children.Add($tabs)
    $timer = New-Object System.Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromSeconds(35)
    $timer.Add_Tick({ $w.Close() })
    $timer.Start()
    $w.Show()
    $handle = (New-Object System.Windows.Interop.WindowInteropHelper($w)).Handle
    [Console]::WriteLine($handle.ToInt64())
    [Console]::Out.Flush()
    $w.Add_Closed({ $w.Dispatcher.InvokeShutdown() })
    [System.Windows.Threading.Dispatcher]::Run()
    exit
}

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
$source = Join-Path $PSScriptRoot '..\native\DesktopPilotHelper.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw $errors[0] }
$names = @('Get-UiInfo','Get-UiBounds','Save-UiTarget','Test-UiTarget','Confirm-UiChange',
    'Type-Background','Invoke-BackgroundClick','Get-BackgroundTextTarget','Resolve-UiClickTarget')
$functions = $ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names
}, $false)
if ($functions.Count -ne $names.Count) { throw 'Missing helper functions' }
foreach ($fn in $functions) { . ([scriptblock]::Create($fn.Extent.Text)) }

function Get-UiElementAtPoint { return $script:fixtureElement }
function Find-FixtureControl([string]$Name) {
    $condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::AutomationIdProperty, $Name)
    $element = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
    if (($null -eq $element) -or ($element.Current.ProcessId -ne $child.Id)) { throw "Missing fixture control $Name" }
    return $element
}
function Test-FixtureClick([string]$Name, [string]$State, [string]$Expected = '') {
    $script:fixtureElement = Find-FixtureControl $Name
    $ref = Save-UiTarget (Get-UiInfo $script:fixtureElement) 'click'
    $result = Invoke-BackgroundClick 0 0 'left' 1 $ref $Expected
    if ((-not $result.ok) -or ($result.verified -ne $State)) { throw "$Name failed: $($result.error) $($result.method) $($result.verified)" }
    $again = Invoke-BackgroundClick 0 0 'left' 1 $ref
    if ($again.error -ne 'UIA_TARGET_CHANGED') { throw 'A click reference was accepted twice' }
    Write-Output "OK $Name $State, replay blocked"
}

# Only resolve the handle announced by this child, never the active window.
$hello = Join-Path ([IO.Path]::GetTempPath()) ('pilot-fixture-' + [Guid]::NewGuid().ToString('N') + '.txt')
$child = $null
try {
    $child = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile','-STA','-ExecutionPolicy','RemoteSigned','-File',('"'+$PSCommandPath+'"'),'-Fixture') -WindowStyle Hidden -PassThru -RedirectStandardOutput $hello
    $limit = [DateTime]::UtcNow.AddSeconds(15)
    do {
        Start-Sleep -Milliseconds 120
        $line = Get-Content -LiteralPath $hello -TotalCount 1 -ErrorAction SilentlyContinue
    } while ((-not $line) -and (-not $child.HasExited) -and ([DateTime]::UtcNow -lt $limit))
    if ($line -notmatch '^[1-9][0-9]+$') { throw 'WPF fixture was not ready' }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]([long]$line))
    if ($root.Current.ProcessId -ne $child.Id) { throw 'Unexpected fixture PID' }

    # A provider returning the requested value for the first read only
    # must not be accepted. A slow provider can converge without a rewrite.
    $reference = Find-FixtureControl 'Edit'
    $provider = New-Object PSObject
    Add-Member -InputObject $provider -MemberType ScriptProperty -Name Current -Value {
        $script:samples++
        if ($script:samples -eq 1) { return @{ Value = 'first' } }
        return @{ Value = 'stable' }
    }
    $script:samples = 0
    $short = Confirm-UiChange $reference $provider 'value' 'first'
    if ($short.ok -or (-not $short.uncertain)) { throw 'Momentary match accepted' }
    $script:samples = 0
    $slow = Confirm-UiChange $reference $provider 'value' 'stable'
    if ((-not $slow.ok) -or ($script:samples -lt 3)) { throw 'Did not wait for stable value' }
    Write-Output 'OK transient match rejected and delayed match accepted'
    foreach ($case in @('Edit','Limited','Locked','Password')) {
        $script:lastBackgroundElement = Find-FixtureControl $case
        $ref = Save-UiTarget (Get-UiInfo $script:lastBackgroundElement) 'type'
        $text = 'Test-' + [char]0x4E2D + [char]0x6587 + '-123'
        $reply = Type-Background $text $ref
        if (($reply | ConvertTo-Json -Compress).Contains('Test-')) { throw 'Value leaked' }
        $expected = switch ($case) {
            'Edit' { 'text-matched' }
            'Limited' { 'UIA_RESULT_UNVERIFIED' }
            'Locked' { 'UIA_VALUE_UNAVAILABLE' }
            'Password' { 'UIA_TARGET_CHANGED' }
        }
        if (($reply.verified -ne $expected) -and ($reply.error -ne $expected)) { throw "$case failed: $($reply.error) $($reply.verified)" }
        Write-Output "OK $case $expected"
    }
    $ref = Save-UiTarget (Get-UiInfo (Find-FixtureControl 'Edit')) 'type'
    $script:lastBackgroundElement = Find-FixtureControl 'Limited'
    if ((Type-Background 'test' $ref).error -ne 'UIA_TARGET_CHANGED') { throw 'Substituted edit was accepted' }
    Write-Output 'OK replacement blocked'
    $caption = Find-FixtureControl 'Caption'
    $box = Get-UiBounds $caption
    # A caption's top pixel can lie above the parent. Use a real interior
    # point and independently test that a miss cannot select the parent.
    $x = [int]($box.x + $box.width / 2)
    $y = [int]($box.y + $box.height / 2)
    $button = Resolve-UiClickTarget $caption $x $y
    if ($button.Current.AutomationId -ne 'Check') { throw 'Nested caption did not resolve to its owner' }
    $owner = Get-UiBounds $button
    $outside = Resolve-UiClickTarget $caption $x ($owner.y - 1)
    if ($outside.Current.AutomationId -ne 'Caption') { throw 'Out-of-box target picked the parent' }
    $script:fixtureElement = $caption
    $ref = Save-UiTarget (Get-UiInfo $button) 'click'
    $reply = Invoke-BackgroundClick $x $y 'left' 1 $ref
    if ($reply.verified -ne 'checked') { throw 'Nested click failed' }
    Write-Output 'OK nested checkbox checked and out-of-bounds rejection'
    Test-FixtureClick 'Check' 'unchecked'
    Test-FixtureClick 'Choice' 'selected' 'RadioOff'
    $script:fixtureElement = Find-FixtureControl 'Second'
    $ref = Save-UiTarget (Get-UiInfo $script:fixtureElement) 'click'
    if ((Invoke-BackgroundClick 0 0 'left' 1 $ref 'RadioOff').error -ne 'UIA_TARGET_CHANGED') {
        throw 'Tab accepted as a radio button'
    }
    $pattern = $script:fixtureElement.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
    if ($pattern.Current.IsSelected) { throw 'Tab changed before requested' }
    Test-FixtureClick 'Second' 'selected' 'TabOff'
    if (-not $pattern.Current.IsSelected) { throw 'Tab selection was not retained' }
    Test-FixtureClick 'Details' 'expanded'
    Test-FixtureClick 'Details' 'collapsed'
} finally {
    if ($child -and (-not $child.HasExited)) { $child.Kill(); $child.WaitForExit() }
    if (Test-Path -LiteralPath $hello) { Remove-Item -LiteralPath $hello -Force }
}
