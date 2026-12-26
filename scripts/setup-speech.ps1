#Requires -Version 7.0
param([switch]$Run)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This installer targets the Windows CPU build of VOICEVOX Engine.' }

$version = '0.26.2'
$archiveName = "voicevox_engine-windows-cpu-$version.7z.001"
$archiveHash = '55824ce0267a121c5d8f47c7d5d82a08b5c072f8417fddd20dc4096ac47aeaaa'
$binaryHash = 'a8c6ec4f4e2b1428d777663023fd7e591af8beda6de3fa63576565e6717482bc'
$root = Join-Path (Split-Path -Parent $PSScriptRoot) '.local/speech'
$destination = Join-Path $root "voicevox-$version"
$engine = Join-Path $destination 'windows-cpu/run.exe'

if (!(Test-Path -LiteralPath $destination)) {
    $url = "https://github.com/VOICEVOX/voicevox_engine/releases/download/$version/$archiveName"
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    $temporary = New-Item -ItemType Directory -Path (Join-Path $root ([Guid]::NewGuid().ToString('N')))
    $archive = Join-Path $temporary.FullName $archiveName
    Write-Host "Downloading VOICEVOX Engine $version for Windows CPU (1.9 GB)..."
    curl.exe --fail --location --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 15 --max-time 3600 --output $archive $url
    if ($LASTEXITCODE -ne 0) { throw "Download failed. See $temporary" }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $archiveHash) {
        throw "Archive checksum mismatch. Not extracting $archive"
    }
    $staging = New-Item -ItemType Directory -Path (Join-Path $temporary.FullName 'engine')
    tar.exe -xf $archive -C $staging.FullName
    if ($LASTEXITCODE -ne 0) { throw "Cannot extract the .7z archive. See $temporary" }
    $executable = Join-Path $staging.FullName 'windows-cpu/run.exe'
    if ((Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -ne $binaryHash) {
        throw 'Unexpected VOICEVOX executable after extraction.'
    }
    $expectedRoot = (Resolve-Path -LiteralPath $root).Path
    if ($staging.Parent.Parent.FullName -ne $expectedRoot -or (Split-Path -Parent $destination) -ne $expectedRoot) {
        throw 'Unexpected VOICEVOX staging path.'
    }
    [IO.Directory]::Move($staging.FullName, $destination)
    Remove-Item -LiteralPath $archive
    [IO.Directory]::Delete($temporary.FullName)
}

if ((Get-FileHash -LiteralPath $engine -Algorithm SHA256).Hash -ne $binaryHash) {
    throw "Unexpected executable. Check the installation under $destination"
}
Write-Host "VOICEVOX Engine $version ready at $engine"
if ($Run) {
    & $engine --host 127.0.0.1 --port 50021 --no-use_gpu --disable_mutable_api --output_log_utf8
    if ($LASTEXITCODE -ne 0) { throw "VOICEVOX Engine exited with code $LASTEXITCODE" }
}
