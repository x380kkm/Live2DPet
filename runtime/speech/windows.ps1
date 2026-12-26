$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()

function Invoke-AliceSpeechRequest($request) {
    $voices = @($synth.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
        @{ id = $_.VoiceInfo.Id; name = $_.VoiceInfo.Name; lang = $_.VoiceInfo.Culture.Name }
    })
    if ($request.op -eq 'list') { return @{ voices = $voices } }
    if ($request.voice) {
        $voice = $voices | Where-Object { $_.id -eq $request.voice } | Select-Object -First 1
    } else {
        $voice = $voices | Where-Object { $_.lang -eq $request.lang } | Select-Object -First 1
        if (!$voice) { $voice = $voices | Where-Object { $_.lang -like "$(($request.lang -split '-')[0])-*" } | Select-Object -First 1 }
        if (!$voice) { $voice = $voices[0] }
    }
    if (!$voice) { return @{ error = 'voice' } }
    $synth.SelectVoice($voice.name)
    # SAPI uses integer speed steps instead of a multiplier.
    $synth.Rate = [int][Math]::Round(5 * [Math]::Log($request.rate, 2))
    $stream = [IO.MemoryStream]::new()
    try {
        $synth.SetOutputToWaveStream($stream)
        $synth.Speak([string]$request.text)
        $synth.SetOutputToNull()
        return @{ wav = [Convert]::ToBase64String($stream.ToArray()) }
    } finally {
        $stream.Dispose()
    }
}

try {
    $synth.SetOutputToNull()
    while ($null -ne ($line = [Console]::ReadLine())) {
        try {
            $reply = Invoke-AliceSpeechRequest (ConvertFrom-Json -InputObject $line)
        } catch {
            $reply = @{ error = 'synthesis' }
        }
        [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 4))
    }
} finally {
    $synth.Dispose()
}
