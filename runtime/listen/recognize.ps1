$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Write-RecognitionPacket($packet) {
    [Console]::WriteLine((ConvertTo-Json -InputObject $packet -Compress))
}

$stage = 'unavailable'
$engine = $null
$stream = $null
$parent = $null
try {
    $request = ConvertFrom-Json -InputObject ([Console]::ReadLine())
    $parent = [Diagnostics.Process]::GetProcessById([int]$request.parent)
    Add-Type -AssemblyName System.Speech
    $stage = 'language'
    $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
        Where-Object { $_.Culture.Name -eq $request.language } | Select-Object -First 1
    if (!$recognizer) { throw 'No local recognizer for the requested language.' }
    $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($recognizer)
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    if ($parent.HasExited) { return }

    $mode = [System.Speech.Recognition.RecognizeMode]::Single
    if ($request.source -eq 'wave') {
        $stage = 'wave'
        $stream = [IO.MemoryStream]::new([Convert]::FromBase64String($request.audio), $false)
        $engine.SetInputToWaveStream($stream)
    } elseif ($request.source -eq 'microphone') {
        $stage = 'device'
        if ($request.continuous) {
            $mode = [System.Speech.Recognition.RecognizeMode]::Multiple
        } else {
            $engine.InitialSilenceTimeout = [TimeSpan]::FromSeconds(10)
        }
        $engine.SetInputToDefaultAudioDevice()
    } else {
        throw 'Explicit input source required.'
    }

    Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier AliceRecognized
    Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -SourceIdentifier AliceCompleted
    $engine.RecognizeAsync($mode)
    $stage = 'recognition'
    Write-RecognitionPacket @{ type = 'ready' }
    # A continuous microphone session must also end if the Electron parent crashes.
    while (!$parent.HasExited) {
        foreach ($entry in @(Get-Event)) {
            Remove-Event -EventIdentifier $entry.EventIdentifier
            $detail = $entry.SourceEventArgs
            if ($entry.SourceIdentifier -eq 'AliceRecognized') {
                Write-RecognitionPacket @{ type = 'result'; text = $detail.Result.Text; confidence = $detail.Result.Confidence }
            } elseif ($entry.SourceIdentifier -eq 'AliceCompleted') {
                if ($detail.Error) { throw $detail.Error }
                Write-RecognitionPacket @{ type = 'done' }
                return
            }
        }
        Start-Sleep -Milliseconds 60
    }
} catch {
    Write-RecognitionPacket @{ type = 'error'; code = $stage }
} finally {
    if ($engine) { $engine.Dispose() }
    if ($stream) { $stream.Dispose() }
    if ($parent) { $parent.Dispose() }
}
