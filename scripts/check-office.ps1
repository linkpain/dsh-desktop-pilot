# Offline COM sample. No user document, clipboard, macro, screenshot or network access.
param([Parameter(Mandatory=$true)][ValidateSet('Excel','Word')][string]$HostApp,
      [ValidateSet('B2:D4')][string]$Check)
$ErrorActionPreference = 'Stop'
$process = if ($HostApp -eq 'Excel') { 'EXCEL' } else { 'WINWORD' }
if (Get-Process -Name $process -ErrorAction SilentlyContinue) {
    throw 'Office host is in use. The offline sample will not attach.'
}
$app = $null
$doc = $null
$owned = $false
try {
    $app = New-Object -ComObject "$HostApp.Application"
    $docs = if ($HostApp -eq 'Excel') { ,$app.Workbooks } else { ,$app.Documents }
    if ($app.Visible -or $docs.Count -ne 0) { throw 'A clean isolated host is required' }
    $owned = $true
    $app.AutomationSecurity = 3
    $doc = $docs.Add()
    if ($HostApp -eq 'Excel') {
        $sheet = $doc.Worksheets.Item(1)
        $sheet.Range('B2').Value2 = 'PILOT'
        $sheet.Range('D4').Value2 = 'CHECK'
        $range = $sheet.Range('B2:D4')
        if ($range.Cells.Count -ne 9 -or $sheet.Range('D4').Value2 -cne 'CHECK') {
            throw 'Unexpected sheet contents'
        }
        Write-Output ($range.Address().Replace('$',''))
    } else {
        if ($Check -cne 'B2:D4') { throw 'Unexpected synthetic range' }
        $doc.Content.Text = "CHECK $Check"
        if ($doc.Content.Text.Trim() -cne 'CHECK B2:D4') { throw 'Unexpected document contents' }
        Write-Output 'checked'
    }
} finally {
    if ($doc) {
        if ($HostApp -eq 'Excel') { $doc.Close($false) }
        else { $doc.Close(0) }
    }
    try {
        if ($owned -and $docs.Count -eq 0 -and -not $app.Visible) { $app.Quit() }
    } catch [Runtime.InteropServices.COMException] {
        # Word may exit after its last hidden document closes. Accept a
        # disconnected proxy only once the private host has actually exited.
        if ($_.Exception.HResult -notin @(-2147023174,-2147417848)) { throw }
        Start-Sleep -Milliseconds 600
        if (Get-Process -Name $process -ErrorAction SilentlyContinue) { throw }
    } finally {
        if ($null -ne $app) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app) }
    }
}
