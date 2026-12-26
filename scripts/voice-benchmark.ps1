# Offline, synthetic input only. PCM is piped directly to Node.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
function Get-SyntheticPcm {
  $tts=New-Object System.Speech.Synthesis.SpeechSynthesizer
  $fmt=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
  try {
    foreach ($v in $tts.GetInstalledVoices()) {
      if (!$v.Enabled -or $v.VoiceInfo.Name -notlike 'Microsoft * Desktop*') {continue}
      if($v.VoiceInfo.Culture.Name -eq 'en-US'){
        $phrases=@('pause','stop','continue','stop task','add requirement, check the total','replace goal, find the book','handoff, I selected the store')
      } elseif($v.VoiceInfo.Culture.Name -eq 'zh-CN') {
        $phrases=@('暂停','停止任务','急停','继续','停止','补充，只看标题','改为，打开记事本','交接，我已经选好门店')
      } else {continue}
      $tts.SelectVoice($v.VoiceInfo.Name)
      foreach($p in $phrases){
        $m=New-Object IO.MemoryStream
        try {
          $tts.SetOutputToAudioStream($m,$fmt)
          $tts.Speak($p)
          $tts.SetOutputToNull()
          [Convert]::ToBase64String($m.ToArray())
        } finally {$m.Dispose()}
      }
    }
  } finally {$tts.Dispose()}
}

Get-SyntheticPcm | node (Join-Path $PSScriptRoot 'voice-benchmark.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Benchmark failed. Check for an English or Chinese Windows Desktop voice and Node.js.' }
