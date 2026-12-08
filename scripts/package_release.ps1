# Requires PowerShell 5.1 or PowerShell 7+
# Packages Fire vs Fire into release-ready zip archives for GitHub Releases

param(
    [string]$Version = "1.10"
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path "$PSScriptRoot\..").Path
$distDir = Join-Path $repoRoot "dist"

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

function New-PosixZip {
    param(
        [Parameter(Mandatory = $true)][string]$SourceDir,
        [Parameter(Mandatory = $true)][string]$DestinationZip
    )
    if (Test-Path $DestinationZip) {
        Remove-Item -Force $DestinationZip
    }
    $resolvedSource = (Resolve-Path $SourceDir).Path.TrimEnd('\', '/')
    $zip = [System.IO.Compression.ZipFile]::Open($DestinationZip, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        Get-ChildItem -Path $resolvedSource -Recurse -File | ForEach-Object {
            $relPath = $_.FullName.Substring($resolvedSource.Length + 1).Replace('\', '/')
            $entry = [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip,
                $_.FullName,
                $relPath,
                [System.IO.Compression.CompressionLevel]::Optimal
            )
            if ($relPath.EndsWith(".sh") -or $relPath.EndsWith(".command")) {
                # 0o100755 << 16 (Unix regular file + rwxr-xr-x execute bits)
                $entry.ExternalAttributes = -2115174400
            } else {
                # 0o100644 << 16 (Unix regular file + rw-r--r--)
                $entry.ExternalAttributes = -2119958528
            }
        }
    } finally {
        $zip.Dispose()
    }
}

if (Test-Path $distDir) {
    Remove-Item -Recurse -Force $distDir
}
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "  Packaging Fire vs Fire v$Version for Release" -ForegroundColor Cyan
Write-Host "=============================================" -ForegroundColor Cyan

# ---------------------------------------------------------------------------
# 1. Package Browser Extension
# ---------------------------------------------------------------------------
Write-Host "`n[1/2] Creating Browser Extension Package..." -ForegroundColor Yellow
$extTemp = Join-Path $distDir "temp_extension"
New-Item -ItemType Directory -Force -Path $extTemp | Out-Null

# Sync official_models.json from native/ as the single source of truth
Copy-Item -Path (Join-Path $repoRoot "native\official_models.json") -Destination (Join-Path $repoRoot "docs\official_models.json") -Force

$extFiles = @(
    "manifest.json",
    "package.json",
    "LICENSE"
)
foreach ($f in $extFiles) {
    $srcPath = Join-Path $repoRoot $f
    if (Test-Path $srcPath) { Copy-Item -Path $srcPath -Destination $extTemp }
}

$extDirs = @("background", "content", "options", "shared", "icons")
foreach ($d in $extDirs) {
    $srcPath = Join-Path $repoRoot $d
    if (Test-Path $srcPath) { Copy-Item -Path $srcPath -Destination $extTemp -Recurse }
}

# Selectively copy runtime docs/, excluding showcase/store/forensic assets
$docsSrc = Join-Path $repoRoot "docs"
$docsDst = Join-Path $extTemp "docs"
if (Test-Path $docsSrc) {
    New-Item -ItemType Directory -Force -Path $docsDst | Out-Null
    $excludedRootFiles = @("showcase.html", "showcase.css", "showcase.js", "test.html", "test.js")
    $excludedAssetFiles = @("ai-balenciaga-pope.jpg", "real-polar-bear.jpg", "preview-fire.jpg")
    Get-ChildItem -Path $docsSrc -Recurse | Where-Object {
        $rel = $_.FullName.Substring($docsSrc.Length + 1)
        if ($rel -match '^(store_screenshots|assets\\forensics)(\\|$)') { return $false }
        if (-not $_.PSIsContainer) {
            if ($rel -notmatch '\\' -and $excludedRootFiles -contains $_.Name) { return $false }
            if ($rel -match '^assets\\' -and ($excludedAssetFiles -contains $_.Name -or $_.Name -match '^(ai|real)_.*\.(png|jpg)$')) { return $false }
        }
        return $true
    } | ForEach-Object {
        $rel = $_.FullName.Substring($docsSrc.Length + 1)
        $targetPath = Join-Path $docsDst $rel
        if ($_.PSIsContainer) {
            if (!(Test-Path $targetPath)) { New-Item -ItemType Directory -Force -Path $targetPath | Out-Null }
        } else {
            Copy-Item -Path $_.FullName -Destination $targetPath -Force
        }
    }
}

$extZip = Join-Path $distDir "FireVsFire-BrowserExtension.zip"
$extZipVersioned = Join-Path $distDir "FireVsFire-BrowserExtension-v$Version.zip"
New-PosixZip -SourceDir $extTemp -DestinationZip $extZip
Copy-Item -Path $extZip -Destination $extZipVersioned -Force

# Build Chrome Web Store / Microsoft Edge Add-ons compliant MV3 package
# (converts Firefox MV2 manifest to Chromium MV3 service_worker + host_permissions)
$chromiumManifestPath = Join-Path $extTemp "manifest.json"
$chromiumManifest = Get-Content -Path $chromiumManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$chromiumManifest.manifest_version = 3
if ($chromiumManifest.content_security_policy -is [string]) {
    $cspStr = $chromiumManifest.content_security_policy
    $chromiumManifest.content_security_policy = [PSCustomObject]@{
        extension_pages = $cspStr
    }
}
if ($chromiumManifest.PSObject.Properties.Name -contains 'browser_action') {
    $baVal = $chromiumManifest.browser_action
    $chromiumManifest.PSObject.Properties.Remove('browser_action')
    $chromiumManifest | Add-Member -NotePropertyName 'action' -NotePropertyValue $baVal -Force
}
if ($chromiumManifest.web_accessible_resources -is [System.Collections.IEnumerable] -and $chromiumManifest.web_accessible_resources.Count -gt 0 -and ($chromiumManifest.web_accessible_resources[0] -is [string])) {
    $warList = @($chromiumManifest.web_accessible_resources)
    $chromiumManifest.web_accessible_resources = @(
        [PSCustomObject]@{
            resources = $warList
            matches   = @("<all_urls>")
        }
    )
}
$chromiumManifest.background = [PSCustomObject]@{
    service_worker = "background/background.js"
}
$mv3Perms = @($chromiumManifest.permissions | Where-Object { $_ -ne '<all_urls>' })
$chromiumManifest.permissions = $mv3Perms
$chromiumManifest | Add-Member -NotePropertyName 'host_permissions' -NotePropertyValue @('<all_urls>') -Force
if ($chromiumManifest.PSObject.Properties.Name -contains 'browser_specific_settings') {
    $chromiumManifest.PSObject.Properties.Remove('browser_specific_settings')
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($chromiumManifestPath, ($chromiumManifest | ConvertTo-Json -Depth 10), $utf8NoBom)

$chromiumZip = Join-Path $distDir "FireVsFire-BrowserExtension-Chrome-Edge.zip"
$chromiumZipVersioned = Join-Path $distDir "FireVsFire-BrowserExtension-Chrome-Edge-v$Version.zip"
New-PosixZip -SourceDir $extTemp -DestinationZip $chromiumZip
Copy-Item -Path $chromiumZip -Destination $chromiumZipVersioned -Force

Remove-Item -Recurse -Force $extTemp
Write-Host "  -> Created: $extZip" -ForegroundColor Green
Write-Host "  -> Created: $extZipVersioned" -ForegroundColor Green
Write-Host "  -> Created: $chromiumZip" -ForegroundColor Green
Write-Host "  -> Created: $chromiumZipVersioned" -ForegroundColor Green

# ---------------------------------------------------------------------------
# 2. Package Backend Native Server
# ---------------------------------------------------------------------------
Write-Host "`n[2/2] Creating Backend Native Server Package..." -ForegroundColor Yellow
$serverTemp = Join-Path $distDir "temp_server"
New-Item -ItemType Directory -Force -Path $serverTemp | Out-Null

Copy-Item -Path (Join-Path $repoRoot "install WINDOWS FireVsFire-NativeHost.bat") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "uninstall WINDOWS FireVsFire-NativeHost.bat") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "install APPLE FireVsFire-NativeHost.command") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "uninstall APPLE FireVsFire-NativeHost.command") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "manifest.json") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "requirements.txt") -Destination $serverTemp
Copy-Item -Path (Join-Path $repoRoot "LICENSE") -Destination $serverTemp

# Copy native folder excluding heavy weight files (*.pt, *.pth) and caches
$nativeSrc = Join-Path $repoRoot "native"
$nativeDst = Join-Path $serverTemp "native"
New-Item -ItemType Directory -Force -Path $nativeDst | Out-Null

Get-ChildItem -Path $nativeSrc -Recurse | Where-Object {
    $_.FullName -notmatch '\\__pycache__' -and
    $_.FullName -notmatch '\\bellows_cache(\\|$)' -and
    $_.FullName -notmatch '\\bellows_jobs(\\|$)' -and
    $_.FullName -notmatch '\\image_libraries(\\|$)' -and
    $_.FullName -notmatch '\\\.qnn_cache(\\|$)' -and
    $_.FullName -notmatch '\\\.venv' -and
    $_.FullName -notmatch '\\classifiers\\bellows_' -and
    $_.Name -ne 'quantize_onnx.py' -and
    $_.Name -notmatch '^\.' -and
    $_.Extension -notin @('.pt', '.pth', '.onnx', '.data', '.log', '.joblib', '.safetensors', '.bin', '.part', '.tmp')
} | ForEach-Object {
    $relPath = $_.FullName.Substring($nativeSrc.Length + 1)
    $targetPath = Join-Path $nativeDst $relPath
    if ($_.PSIsContainer) {
        if (!(Test-Path $targetPath)) { New-Item -ItemType Directory -Force -Path $targetPath | Out-Null }
    } else {
        Copy-Item -Path $_.FullName -Destination $targetPath -Force
    }
}

# Ensure POSIX shell scripts and .command launchers keep LF line endings without BOM.
Get-ChildItem -Path $serverTemp -Recurse -File -Include *.sh, *.command | ForEach-Object {
    $raw = [System.IO.File]::ReadAllText($_.FullName)
    $lf = $raw.Replace("`r`n", "`n").Replace("`r", "`n")
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($_.FullName, $lf, $utf8NoBom)
}

# Sanitize native host manifests inside staging folder so personal local paths are never packaged
Get-ChildItem -Path $nativeDst -Filter "manifest.*.json" -File | ForEach-Object {
    try {
        $manifestObj = Get-Content -Path $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        $manifestObj.path = "run_host.bat"
        $manifestObj | ConvertTo-Json -Depth 5 | Set-Content -Path $_.FullName -Encoding UTF8
    } catch {
        Write-Warning "Failed to sanitize $($_.Name): $_"
    }
}

$serverZip = Join-Path $distDir "FireVsFire-NativeHost.zip"
$serverZipVersioned = Join-Path $distDir "FireVsFire-NativeHost-v$Version.zip"
New-PosixZip -SourceDir $serverTemp -DestinationZip $serverZip
Copy-Item -Path $serverZip -Destination $serverZipVersioned -Force
Remove-Item -Recurse -Force $serverTemp
Write-Host "  -> Created: $serverZip" -ForegroundColor Green
Write-Host "  -> Created: $serverZipVersioned" -ForegroundColor Green

Write-Host "`n=============================================" -ForegroundColor Cyan
Write-Host "  Packaging Complete! Output in ./dist/" -ForegroundColor Cyan
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host "When publishing to GitHub Releases:"
Write-Host "  1. Attach: $extZip"
Write-Host "  2. Attach: $chromiumZip"
Write-Host "  3. Attach: $serverZip"
Write-Host "  4. Attach: native/classifiers/fvf_heimdall_02_best.pt"
Write-Host "  5. Attach: native/classifiers/fvf_heimdall_03_best.pt"
