param([string]$NicotineDataDirectory = (Join-Path $env:APPDATA 'nicotine'))
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'feishin_discovery'
$pluginRoot = Join-Path $NicotineDataDirectory 'plugins'
$target = Join-Path $pluginRoot 'feishin_discovery'
if (!(Test-Path -LiteralPath (Join-Path $source '__init__.py'))) { throw 'Plugin source is missing.' }
if (Test-Path -LiteralPath $target) {
    $existing = Get-FileHash -LiteralPath (Join-Path $target '__init__.py') -Algorithm SHA256
    $incoming = Get-FileHash -LiteralPath (Join-Path $source '__init__.py') -Algorithm SHA256
    if ($existing.Hash -eq $incoming.Hash) {
        Write-Host 'Plugin is already installed. Enable Feishin Discovery in Nicotine+ plugin preferences.'
        exit 0
    }
    throw 'An existing Feishin Discovery plugin differs. Disable it and preserve that folder before updating. No files changed.'
}
New-Item -ItemType Directory -Path $pluginRoot -Force | Out-Null
Copy-Item -LiteralPath $source -Destination $target -Recurse
foreach ($name in @('__init__.py', 'PLUGININFO')) {
    if ((Get-FileHash -LiteralPath (Join-Path $source $name)).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $target $name)).Hash) { throw "Plugin verification failed: $name" }
}
Write-Host 'Plugin installed. In Nicotine+ plugin preferences, enable Feishin Discovery. Live configuration was not edited.'
