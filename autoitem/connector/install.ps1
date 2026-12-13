param(
    [string] $InstallDirectory = (Join-Path $env:LOCALAPPDATA 'AutoItemEdgeBridge'),
    [string] $PythonExecutable,
    [string] $AutoItemPath,
    [ValidatePattern('^[a-p]{32}$')]
    [string] $ExtensionId,
    [switch] $RegisterOnly,
    [switch] $UpdateHostScripts,
    [switch] $SkipRegistration
)

$ErrorActionPreference = 'Stop'
$InstallDirectory = [IO.Path]::GetFullPath($InstallDirectory)
$name = 'com.autoitem.shop_submit'
$executable = Join-Path $InstallDirectory 'AutoItemBridge.exe'
$hostManifest = Join-Path $InstallDirectory 'native-host.json'
$bridgedScript = Join-Path $InstallDirectory 'bridge.py'
$pythonFile = Join-Path $InstallDirectory 'python-path.txt'
$shops = Join-Path $InstallDirectory 'shops.json'
$utf8 = [Text.UTF8Encoding]::new($false)

if (-not $ExtensionId) {
    $extensionRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../dist')).TrimEnd('\')
    if (-not (Test-Path -LiteralPath (Join-Path $extensionRoot 'manifest.json') -PathType Leaf)) {
        throw 'Build dist first or specify the loaded extension ID with -ExtensionId.'
    }
    $browserManifest = Get-Content -Raw -Encoding UTF8 (Join-Path $extensionRoot 'manifest.json') |
        ConvertFrom-Json
    if ($browserManifest.key) {
        $idMaterial = [Convert]::FromBase64String($browserManifest.key)
    } else {
        # Chromium crx_file::id_util::GenerateIdForPath hashes the native path.
        # On Windows it uppercases only the drive letter and uses UTF-16LE.
        if ($extensionRoot -cmatch '^[a-z]:') {
            $extensionRoot = $extensionRoot.Substring(0, 1).ToUpperInvariant() + $extensionRoot.Substring(1)
        }
        $idMaterial = [Text.Encoding]::Unicode.GetBytes($extensionRoot)
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $hash.ComputeHash($idMaterial)
    } finally { $hash.Dispose() }
    $ExtensionId = -join ($bytes[0..15] | ForEach-Object {
        [char](97 + ($_ -shr 4))
        [char](97 + ($_ -band 15))
    })
}
$ExtensionId = $ExtensionId.ToLowerInvariant()

if ($RegisterOnly) {
    foreach ($file in @($executable, $bridgedScript, $pythonFile, $shops)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
            throw "Existing connector is incomplete: $file. Run again without -RegisterOnly."
        }
    }
    $python = [IO.File]::ReadAllText($pythonFile).Trim()
    if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
        throw 'Existing connector Python is missing. Run again without -RegisterOnly.'
    }
} else {
    $shopSettings = if (Test-Path -LiteralPath $shops) {
        Get-Content -LiteralPath $shops -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    if (-not $AutoItemPath) {
        $AutoItemPath = if ($shopSettings.autoitemPath) { $shopSettings.autoitemPath } else {
            (Get-Content -Raw -Encoding UTF8 (Join-Path $PSScriptRoot 'shops.json') | ConvertFrom-Json).autoitemPath
        }
    }
    $AutoItemPath = [IO.Path]::GetFullPath($AutoItemPath)
    $autoitemConfig = Get-Content -Raw -Encoding UTF8 (Join-Path $AutoItemPath 'config.json') | ConvertFrom-Json
    if (-not $autoitemConfig.ACCOUNTS -or -not (Test-Path -LiteralPath (Join-Path $AutoItemPath 'autoitem.py'))) {
        throw "AutoItem at $AutoItemPath needs the unified account configuration."
    }
    if ($shopSettings -and -not $shopSettings.autoitemPath) {
        foreach ($route in $shopSettings.PSObject.Properties) {
            $shopId = [string] $route.Value.activeShop
            $target = $autoitemConfig.SHOP_PROFILES.PSObject.Properties[$shopId]
            if (-not $target -or [string] $target.Value.SOURCE_SHOP_ID -ne $route.Name -or
                $target.Value.IMPORT_SHOP_NAME -cne $route.Value.name) {
                throw "Legacy route $($route.Name) does not match unified AutoItem. Existing connector was kept."
            }
        }
    }
    if (-not $PythonExecutable) {
        $PythonExecutable = (Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
    }
    $python = & $PythonExecutable -c 'import sys; print(sys.executable)'
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $python -PathType Leaf)) {
        throw 'Python 3 executable not found.'
    }
    if (-not $SkipRegistration) {
        $runtime = Join-Path $InstallDirectory 'runtime'
        $runtimePython = Join-Path $runtime 'Scripts/python.exe'
        if (-not (Test-Path -LiteralPath $runtimePython)) {
            & $python -m venv $runtime
            if ($LASTEXITCODE -ne 0) { throw 'Could not create the connector runtime.' }
        }
        & $runtimePython -m pip install --disable-pip-version-check 'playwright==1.54.0'
        if ($LASTEXITCODE -ne 0) { throw 'Could not install the AutoItem Playwright dependency.' }
        $python = $runtimePython
    }

    $framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if (-not (Test-Path -LiteralPath $framework)) {
        $framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
    }
    New-Item -ItemType Directory -Force -Path $InstallDirectory | Out-Null
    & $framework /nologo /target:exe "/out:$executable" (Join-Path $PSScriptRoot 'Launcher.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the Windows connector.' }
    $newSettings = @{ autoitemPath = $AutoItemPath } | ConvertTo-Json
    if (-not (Test-Path -LiteralPath $shops)) {
        [IO.File]::WriteAllText($shops, $newSettings, $utf8)
    } elseif ($shopSettings.autoitemPath -ne $AutoItemPath) {
        $backupDirectory = Join-Path $InstallDirectory 'config-backups'
        New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
        $backup = Join-Path $backupDirectory "shops-$(Get-Date -Format yyyyMMdd-HHmmssfff).json"
        $temporary = "$shops.$([Guid]::NewGuid().ToString('N')).tmp"
        [IO.File]::WriteAllText($temporary, $newSettings, $utf8)
        [IO.File]::Replace($temporary, $shops, $backup)
    }
    [IO.File]::WriteAllText($pythonFile, $python, $utf8)
}

if ($UpdateHostScripts -or -not $RegisterOnly) {
    # Publish the audit module before the bridge imports it. Existing requests can finish.
    foreach ($file in @('audit_jobs.py', 'bridge.py')) {
        $source = Join-Path $PSScriptRoot $file
        $output = Join-Path $InstallDirectory $file
        $temporary = "$output.$([Guid]::NewGuid().ToString('N')).tmp"
        [IO.File]::Copy($source, $temporary)
        if (Test-Path -LiteralPath $output -PathType Leaf) {
            [IO.File]::Replace($temporary, $output, [NullString]::Value)
        } else {
            [IO.File]::Move($temporary, $output)
        }
    }
}

$browserKeys = @(
    "Software\Microsoft\Edge\NativeMessagingHosts\$name",
    "Software\Google\Chrome\NativeMessagingHosts\$name"
)
$views = @([Microsoft.Win32.RegistryView]::Registry32)
if ([Environment]::Is64BitOperatingSystem) {
    $views += [Microsoft.Win32.RegistryView]::Registry64
}

$priorManifests = @($hostManifest)
if (-not $SkipRegistration) {
    foreach ($view in $views) {
        $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
        try {
            foreach ($keyPath in $browserKeys) {
                $key = $registry.OpenSubKey($keyPath)
                if ($key) {
                    try { $priorManifests += $key.GetValue('') }
                    finally { $key.Dispose() }
                }
            }
        } finally { $registry.Dispose() }
    }
}

$origins = @("chrome-extension://$ExtensionId/")
foreach ($previous in ($priorManifests | Select-Object -Unique)) {
    if (-not $previous -or -not (Test-Path -LiteralPath $previous -PathType Leaf)) { continue }
    $existing = Get-Content -LiteralPath $previous -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($existing.name -ne $name -or $existing.type -ne 'stdio') {
        throw "Unexpected native host manifest: $previous"
    }
    foreach ($origin in $existing.allowed_origins) {
        if ($origin -cmatch '^chrome-extension://[a-p]{32}/$') {
            $origins += $origin
        }
    }
}

$hostConfig = @{
    name = $name
    description = 'AutoItem shop export connector'
    path = $executable
    type = 'stdio'
    allowed_origins = @($origins | Select-Object -Unique)
}
$hostContents = $hostConfig | ConvertTo-Json
if (Test-Path -LiteralPath $hostManifest -PathType Leaf) {
    $temporary = "$hostManifest.$([Guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temporary, $hostContents, $utf8)
    [IO.File]::Replace($temporary, $hostManifest, [NullString]::Value)
} else {
    [IO.File]::WriteAllText($hostManifest, $hostContents, $utf8)
}

if (-not $SkipRegistration) {
    foreach ($view in $views) {
        $registry = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
        try {
            foreach ($keyPath in $browserKeys) {
                $key = $registry.CreateSubKey($keyPath)
                try { $key.SetValue('', $hostManifest, [Microsoft.Win32.RegistryValueKind]::String) }
                finally { $key.Dispose() }
            }
        } finally { $registry.Dispose() }
    }
}
Write-Output "Connector: $executable"
Write-Output "Chrome / Edge extension ID: $ExtensionId"
