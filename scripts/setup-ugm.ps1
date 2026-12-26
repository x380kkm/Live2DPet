#Requires -Version 7.0
param([string]$InstallRoot = $env:ALICEVTB_UGM_HOME, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'

if (!$IsWindows -or ![Environment]::Is64BitOperatingSystem) {
    throw 'The Universal Game MCP integration requires 64-bit Windows.'
}
$specDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'adapters/ugm'
$release = Get-Content -LiteralPath (Join-Path $specDir 'release.json') -Raw -Encoding utf8 | ConvertFrom-Json
if (!$InstallRoot) {
    $appHome = if ($env:ALICEVTB_HOME) { $env:ALICEVTB_HOME } else { Join-Path $HOME '.alicevtb' }
    $InstallRoot = Join-Path $appHome 'integrations/ugm'
}
if ($InstallRoot -notmatch '^[A-Za-z]:[\\/]') { throw 'Use a local, absolute UGM installation path.' }
$root = [IO.Path]::GetFullPath($InstallRoot)
$source = Join-Path $root 'source'
$venv = Join-Path $root '.venv'
$python = Join-Path $venv 'Scripts/python.exe'
$server = Join-Path $venv 'Lib/site-packages/ugm/server.py'
$owner = Join-Path $venv 'alicevtb-ugm.revision'
$runner = Join-Path $root 'alicevtb_window.py'
$runnerSource = Join-Path $specDir 'window.py'
$fixture = Join-Path $source 'tests/fixtures/sim_fixture.png'
$requirements = Join-Path $source 'requirements.txt'

function Get-UgmTextDigest([string]$Path) {
    $text = (Get-Content -LiteralPath $Path -Raw -Encoding utf8).Replace("`r`n", "`n")
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($text)))
}

if (!$CheckOnly) {
    Get-Command git, uv -ErrorAction Stop | Out-Null
    if (Test-Path -LiteralPath $venv) {
        $managed = (Test-Path -LiteralPath $owner) -and (Get-Content -LiteralPath $owner -Raw -Encoding utf8).Trim() -eq $release.revision
        $compatible = (Test-Path -LiteralPath $server) -and (Get-UgmTextDigest $server) -eq $release.serverSha256
        if (!$managed -and !$compatible) { throw 'Refusing to modify an unrelated Python environment.' }
    }
    if ((Test-Path -LiteralPath $runner) -and (Get-UgmTextDigest $runner) -ne (Get-UgmTextDigest $runnerSource)) {
        throw 'The existing window adapter differs. Choose a new installation directory.'
    }
    if (!(Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Path $root | Out-Null }
    if (!(Test-Path -LiteralPath $source)) {
        git clone --no-checkout --filter=blob:none $release.repository $source
        if ($LASTEXITCODE -ne 0) { throw 'Could not download Universal Game MCP.' }
        git -C $source checkout --detach $release.revision
        if ($LASTEXITCODE -ne 0) { throw 'Could not check out the pinned UGM revision.' }
    }
    $commit = git -C $source rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0 -or $commit -ne $release.revision) {
        throw 'The destination has a different UGM revision. Choose a new empty installation directory.'
    }
    $changes = git -C $source status --porcelain
    if ($LASTEXITCODE -ne 0 -or $changes) { throw 'UGM checkout has local changes. It was not modified.' }
    if ((Get-UgmTextDigest $requirements) -ne $release.requirementsSha256) {
        throw 'Unexpected upstream requirements. No dependencies were installed.'
    }
    if (!(Test-Path -LiteralPath $venv)) {
        uv venv --python 3.12 $venv
        if ($LASTEXITCODE -ne 0) { throw 'Cannot create an isolated Python 3.12 environment.' }
        Set-Content -LiteralPath $owner -Value $release.revision -Encoding utf8 -NoNewline
    }
    if (!(Test-Path -LiteralPath (Join-Path $venv 'pyvenv.cfg'))) { throw 'Not a dedicated Python environment.' }
    & $python -I -B -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3,12) and sys.prefix != sys.base_prefix else 1)'
    if ($LASTEXITCODE -ne 0) { throw 'The destination must contain an isolated Python 3.12 environment.' }
    uv pip install --python $python --link-mode copy --only-binary ':all:' -r $requirements
    if ($LASTEXITCODE -ne 0) { throw 'Cannot install the pinned UGM dependencies.' }
    if (!(Test-Path -LiteralPath $server)) {
        uv pip install --python $python --link-mode copy --no-deps $source
        if ($LASTEXITCODE -ne 0) { throw 'Cannot install the UGM package.' }
    }
    uv pip check --python $python
    if ($LASTEXITCODE -ne 0) { throw 'UGM dependency validation failed.' }
    if (!(Test-Path -LiteralPath $runner)) { Copy-Item -LiteralPath $runnerSource -Destination $runner }
}

if ((Get-FileHash -LiteralPath $fixture -Algorithm SHA256).Hash -ne $release.fixtureSha256) {
    throw 'UGM fixture verification failed. No capture was attempted.'
}
if ((Get-UgmTextDigest $server) -ne $release.serverSha256) {
    throw 'The installed MCP server does not match the supported revision.'
}
if ((Get-UgmTextDigest $runner) -ne (Get-UgmTextDigest $runnerSource)) {
    throw 'The window-only capture adapter differs. Choose a new installation directory.'
}
& $python -I -B -c 'import sys,importlib.metadata as md; print(md.version("universal-game-mcp")); sys.exit(0 if md.version("universal-game-mcp") == sys.argv[1] else 1)' $release.version
if ($LASTEXITCODE -ne 0) { throw 'Unexpected UGM package version.' }
Write-Host "Verified Universal Game MCP at $root"
Write-Host 'Select Universal Game MCP in AliceVTB to try the fixed offline image. No game is needed.'
