#Requires -Version 5.1
# Run with Windows PowerShell x64 after building the EXE. Audio stays in RAM.
# Optional -BuildPath must point to a trusted local build of Desktop Pilot.
[CmdletBinding()]
param([Alias('Exe')][string]$BuildPath, [switch]$Extra, [string]$Wav, [string]$Language="zh-CN")

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
if (-not $BuildPath) {
    $root = Split-Path $PSScriptRoot -Parent
    $version = (Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
    $BuildPath = Join-Path $root "dist/DesktopPilot-$version-win-x64.exe"
}
$assembly = [Reflection.Assembly]::LoadFile((Resolve-Path -LiteralPath $BuildPath).Path)
$type = $assembly.GetType('PilotSpeech', $true)
$loader = $type.GetMethod('LoadGrammars', [Reflection.BindingFlags]'Static, NonPublic')
$filter = $type.GetMethod('DispatchConfidence', [Reflection.BindingFlags]'Static, NonPublic')
$hint = $type.GetMethod('ReviewHint', [Reflection.BindingFlags]'Static, NonPublic')
if (-not $loader -or -not $filter -or -not $hint) { throw 'Build the current Desktop Pilot version first.' }

# Optional user-provided WAV. Never open a microphone or dispatch a command.
if ($Wav) {
    $local = Get-Item -LiteralPath $Wav
    if ($local.Extension -ne '.wav' -or $local.Length -gt 16MB) { throw 'Use a short WAV (16 MB maximum).' }
    $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine ([Globalization.CultureInfo]::GetCultureInfo($Language))
    try {
        $parameters = New-Object 'object[]' 1
        $parameters[0] = $rec.PSObject.BaseObject
        $loader.Invoke($null, $parameters)
        $rec.SetInputToWaveFile($local.FullName)
        $result=$rec.Recognize()
        if (-not $result) { Write-Output 'No match'; return }
        $values = [object[]]@([string]$result.Grammar.Name, [string]$result.Text, [single]$result.Confidence)
        $score = $filter.Invoke($null, $values)
        Write-Output ([PSCustomObject]@{Transcript=$result.Text; Confidence=$score; ReviewOnly=($score -lt 0.45)})
    } finally { $rec.Dispose() }
    return
}

# Check the expected control, edit prefix or absence of a control. The text of a
# dictated edit still needs human review even if the prefix is right.
$cases = @{
    'zh-CN' = @{
        control = @('暂停','停止任务','急停','继续','停止')
        edit = @('补充，只看标题','改为，打开记事本','交接，我已经选好门店')
        other = @('不要停止任务','我还没说完','取消勾选','打开记事本','只看标题','关闭窗口',
                  '不要继续，先让我检查','不要停止','请不要停止','不要取消任务','取消全选','继续检查任务')
    }
    'en-US' = @{
        control = @('pause','stop','continue','stop task')
        edit = @('add requirement, check the total','replace goal, find the book','handoff, I selected the store')
        other = @('do not stop','describe this window','show me the total','please do not stop',"don't stop",
                  'stop by the store','continue reading','the task is not done','why did you stop','cancel the selection','pass','cause')
    }
}
# Preserve the original 58-case benchmark. Optionally add controls embedded in
# ordinary phrases and similar-sounding words to check for accidental triggers.
if ($Extra) {
    $cases['zh-CN'].other += @('停止播放音乐','不要暂停任务','这个任务不能停止','停止按钮在哪里','继续播放音乐','打开任务管理器')
    $cases['en-US'].other += @('do not stop task','stop task manager','stop talking','stop asking','never stop this task','the stop button')
}
$controls = '^(?:请[ ,]*|please[, ]+)?(?:暂停(?:一下|任务|当前任务)?|等一下|先等等|急停|紧急停止|继续(?:执行|任务)?|恢复执行|(?:停止|终止|停下|不做了|算了|取消)(?:(?:当前|这个|本次)?任务)?|hold on|stop now|(?:pause|resume|continue|stop|cancel)(?: (?:the |this )?task)?)$'
$tested = 0
$falseControls = 0
$reviewable = 0
$timer = [Diagnostics.Stopwatch]::StartNew()
$tts = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    foreach ($locale in 'zh-CN','en-US') {
        $info = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
            Where-Object { $_.Culture.Name -eq $locale } | Select-Object -First 1
        $voices = @($tts.GetInstalledVoices() | Where-Object {
            $_.Enabled -and $_.VoiceInfo.Culture.Name -eq $locale -and $_.VoiceInfo.Name -like 'Microsoft * Desktop*'
        })
        if (-not $info -or -not $voices.Count) { Write-Warning "Skipping $locale (no local recognizer or voice)"; continue }
        foreach ($voice in $voices) {
            $tts.SelectVoice($voice.VoiceInfo.Name)
            $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine($info)
            try {
                $parameters = New-Object 'object[]' 1
                $parameters[0] = $rec.PSObject.BaseObject
                $loader.Invoke($null, $parameters)
                $rejection = @{ result = $null }
                $rec.add_SpeechRecognitionRejected({
                    param($sender, $eventArgs)
                    $rejection.result = $eventArgs.Result
                })
                $rec.InitialSilenceTimeout = [TimeSpan]::Zero
                $rec.EndSilenceTimeout = [TimeSpan]::FromMilliseconds(350)
                $rec.EndSilenceTimeoutAmbiguous = [TimeSpan]::FromMilliseconds(600)
                Write-Output $voice.VoiceInfo.Name
                foreach ($kind in 'control','edit','other') {
                    $pass = 0
                    $phrases = $cases[$locale][$kind]
                    foreach ($phrase in $phrases) {
                        $memory = New-Object IO.MemoryStream
                        try {
                            $tts.SetOutputToWaveStream($memory)
                            $tts.Speak($phrase)
                            $tts.SetOutputToNull()
                            $memory.Position = 0
                            $rec.SetInputToWaveStream($memory)
                            $rejection.result = $null
                            $result = $rec.Recognize([TimeSpan]::FromSeconds(4))
                            $score = 0.0
                            if ($result) {
                                $values = [object[]]@([string]$result.Grammar.Name, [string]$result.Text, [single]$result.Confidence)
                                $score = $filter.Invoke($null, $values)
                            }
                            $heard = if ($score -ge 0.45) { $result.Text.Trim().TrimEnd([char[]]'。！.!，,') } else { '' }
                            $ok = switch ($kind) {
                                control { $heard -eq $phrase }
                                edit { $heard.StartsWith(($phrase -split '[,，]')[0], [StringComparison]::OrdinalIgnoreCase) }
                                other {
                                    $control = $heard.Normalize([Text.NormalizationForm]::FormKC) -replace '(?<=[\u3400-\u9fff]) +(?=[\u3400-\u9fff])',''
                                    $control -notmatch $controls
                                }
                            }
                            $tested++
                            if ($ok) { $pass++ } else {
                                if ($kind -eq 'other') { $falseControls++ }
                                Write-Output ("  Miss: {0} -> {1} ({2:N2})" -f $phrase, $result.Text, $score)
                                # A rejected hypothesis is a hint. It must never count as a match.
                                if (!$result -and $rejection.result) {
                                    $parameters[0] = $rejection.result.PSObject.BaseObject
                                    $candidate = $hint.Invoke($null, $parameters)
                                    if ($candidate) {
                                        Write-Output ("    Review only: {0}" -f $candidate)
                                        $reviewable++
                                    }
                                }
                            }
                            Write-Verbose ("{0} -> {1} ({2:N2})" -f $phrase, $result.Text, $score)
                        } finally {
                            $rec.SetInputToNull()
                            $memory.Dispose()
                        }
                    }
                    Write-Output ("  {0}: {1}/{2}" -f $kind, $pass, $phrases.Count)
                }
            } finally { $rec.Dispose() }
        }
    }
} finally { $tts.Dispose() }
Write-Output ("{0} synthetic phrases in {1:N1}s, {2} false controls" -f $tested, $timer.Elapsed.TotalSeconds, $falseControls)
Write-Output ("{0} missed phrases with a review hint, excluded from passes" -f $reviewable)
if (-not $tested) { throw 'No matching system speech packs for this test.' }
if ($falseControls) { throw 'An unrelated phrase was recognized as a control.' }
