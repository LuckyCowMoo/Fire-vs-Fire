# Requires Windows PowerShell 5.1 or PowerShell 7+
# Registers the Firefox Native Messaging host and fixes manifest paths
# Usage (include the whole line stupid):
#   pwsh -File ./install-firefox.ps1
#   powershell -ExecutionPolicy Bypass -File .\install-firefox.ps1

param(
  [string]$HostName,
  [string]$ExtensionId,
  [string]$ChromeExtensionId,
  [string]$PythonPath
)

$ErrorActionPreference = 'Stop'

function Resolve-PythonPath {
  param([string]$ExplicitPath)
  if ($ExplicitPath -and (Test-Path $ExplicitPath)) { return (Resolve-Path $ExplicitPath).Path }
  # Try Python launcher (prefer 3.11)
  try {
    $pyExe = (Get-Command py -ErrorAction Stop).Source
    $resolved = & $pyExe -3.11 -c "import sys; print(sys.executable)" | Select-Object -First 1
    if ($resolved) { return $resolved }
    $resolved = & $pyExe -3 -c "import sys; print(sys.executable)" | Select-Object -First 1
    if ($resolved) { return $resolved }
  }
  catch {}
  try {
    $cmd = Get-Command python -ErrorAction Stop
    return $cmd.Source
  }
  catch {}
  throw 'Python not found. Provide -PythonPath or install Python 3.'
}

function Resolve-ExtensionId {
  param([string]$ManifestPath, [string]$ExplicitId, [string]$NativeManifestPath)
  if ($ExplicitId) { return $ExplicitId }
  if (Test-Path $ManifestPath) {
    try {
      $extManifest = Get-Content -Raw -Path $ManifestPath | ConvertFrom-Json
      $id = $extManifest.browser_specific_settings.gecko.id
      if ($id) { return $id }
    }
    catch {}
  }
  if ($NativeManifestPath -and (Test-Path $NativeManifestPath)) {
    try {
      $nativeManifest = Get-Content -Raw -Path $NativeManifestPath | ConvertFrom-Json
      if ($nativeManifest.allowed_extensions -and $nativeManifest.allowed_extensions.Count -gt 0) {
        return $nativeManifest.allowed_extensions[0]
      }
    }
    catch {}
  }
  return 'template@example.com'
}

function Resolve-ChromeExtensionId {
  param([string]$ManifestPath, [string]$ExplicitChromeId)
  if ($ExplicitChromeId) { return $ExplicitChromeId }
  if (Test-Path $ManifestPath) {
    try {
      $extManifest = Get-Content -Raw -Path $ManifestPath | ConvertFrom-Json
      $pubKeyB64 = $extManifest.key
      if ($pubKeyB64) {
        $derBytes = [Convert]::FromBase64String($pubKeyB64)
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $hash = $sha.ComputeHash($derBytes)
        $hex32 = -join ($hash[0..15] | ForEach-Object { $_.ToString('x2') })
        return -join ($hex32.ToCharArray() | ForEach-Object { [char]([int][char]'a' + [Convert]::ToInt32($_, 16)) })
      }
    }
    catch {}
  }
  return 'edenejcphnkefnicbnfgeidiihhbiiaa'
}

function Discover-InstalledChromiumExtensionIds {
  $found = [System.Collections.Generic.List[string]]::new()
  $userDataDirs = @(
    (Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\Edge\User Data'),
    (Join-Path $env:LOCALAPPDATA 'BraveSoftware\Brave-Browser\User Data'),
    (Join-Path $env:LOCALAPPDATA 'Chromium\User Data'),
    (Join-Path $env:LOCALAPPDATA 'Vivaldi\User Data'),
    (Join-Path $env:APPDATA 'Opera Software\Opera Stable'),
    (Join-Path $env:APPDATA 'Opera Software\Opera GX Stable')
  )
  foreach ($root in $userDataDirs) {
    if (-not $root -or -not (Test-Path $root)) { continue }
    $prefFiles = @()
    foreach ($fn in @('Secure Preferences', 'Preferences')) {
      $direct = Join-Path $root $fn
      if (Test-Path $direct) { $prefFiles += $direct }
    }
    Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | ForEach-Object {
      foreach ($fn in @('Secure Preferences', 'Preferences')) {
        $sub = Join-Path $_.FullName $fn
        if (Test-Path $sub) { $prefFiles += $sub }
      }
    }
    foreach ($pf in $prefFiles) {
      try {
        $json = Get-Content -Raw -Path $pf -Encoding UTF8 | ConvertFrom-Json
        $settings = $json.extensions.settings
        if (-not $settings) { continue }
        foreach ($prop in $settings.PSObject.Properties) {
          $eid = $prop.Name
          $info = $prop.Value
          $extName = ''
          if ($info.manifest -and $info.manifest.name) {
            $extName = [string]$info.manifest.name
          } elseif ($info.path -and (Test-Path $info.path)) {
            $unpackedManifest = Join-Path ([string]$info.path) 'manifest.json'
            if (Test-Path $unpackedManifest) {
              try {
                $um = Get-Content -Raw -Path $unpackedManifest -Encoding UTF8 | ConvertFrom-Json
                if ($um.name) { $extName = [string]$um.name }
              } catch {}
            }
          }
          if ($extName -match '^\s*Fire\s+Vs\s+Fire\s*$' -and $eid -match '^[a-p]{32}$') {
            if (-not $found.Contains($eid)) { $found.Add($eid) }
          }
        }
      } catch {}
    }
  }
  return $found.ToArray()
}

function Ensure-Venv {
  param([string]$BasePython, [string]$VenvPath)
  if (!(Test-Path $VenvPath)) {
    Write-Host "Creating virtual environment at: $VenvPath"
    & $BasePython -m venv $VenvPath
    if ($LASTEXITCODE -ne 0) {
      throw "Failed to create virtual environment at $VenvPath"
    }
  }
  $venvPython = Join-Path $VenvPath 'Scripts\python.exe'
  if (!(Test-Path $venvPython)) {
    throw "Venv python not found at $venvPython"
  }
  return $venvPython
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestPath = Join-Path $scriptRoot 'manifest.firefox.json'
$echoHostPath = Join-Path $scriptRoot 'echo_host_V2.py'
$runHostPath = Join-Path $scriptRoot 'run_host.bat'
$repoRoot = Split-Path -Parent $scriptRoot
$extensionManifestPath = Join-Path $repoRoot 'manifest.json'
$requirementsPath = Join-Path $repoRoot 'requirements.txt'
$venvRoot = Join-Path $repoRoot '.venv'

if (!(Test-Path $manifestPath)) { throw "Manifest not found: $manifestPath" }
if (!(Test-Path $echoHostPath)) { throw "Host script not found: $echoHostPath" }
if (!(Test-Path $runHostPath)) { throw "Host runner not found: $runHostPath" }
if (!(Test-Path $requirementsPath)) { throw "Requirements file not found: $requirementsPath" }

$pythonExe = Resolve-PythonPath -ExplicitPath $PythonPath
$venvPython = Ensure-Venv -BasePython $pythonExe -VenvPath $venvRoot
$resolvedExtensionId = Resolve-ExtensionId -ManifestPath $extensionManifestPath -ExplicitId $ExtensionId -NativeManifestPath $manifestPath
if (-not $resolvedExtensionId) {
  $resolvedExtensionId = 'template@example.com'
}
Write-Host "Using Python: $pythonExe"
Write-Host "Venv Python: $venvPython"
Write-Host "Host script: $echoHostPath"
Write-Host "Manifest: $manifestPath"

# Hardware-aware accelerator detection (NVIDIA CUDA vs Snapdragon X Elite NPU/DirectML)
Write-Host "`n=== Checking GPU / NPU hardware & installing Python dependencies ==="
& $venvPython -m pip install --upgrade pip

$hasNvidia = $false
$hasSnapdragon = $false
$gpus = @()
$cpu = $null
$npus = @()

try {
  $gpus = Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name
  $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name -First 1

  # Check PnP devices for Hexagon / NPU / ComputeAccelerator
  try {
    $pnpAccelerators = Get-PnpDevice -Class 'ComputeAccelerator' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FriendlyName
    if ($pnpAccelerators) { $npus += $pnpAccelerators }
  } catch {}
  try {
    $pnpNpus = Get-PnpDevice -ErrorAction SilentlyContinue | Where-Object {
      $_.FriendlyName -match 'Hexagon|NPU|Neural|AI Boost|Qualcomm.*Accelerator'
    } | Select-Object -ExpandProperty FriendlyName
    if ($pnpNpus) { $npus += $pnpNpus }
  } catch {}
  if (-not $npus -or $npus.Count -eq 0) {
    try {
      $cimNpus = Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -match 'NPU|Hexagon|Neural|AI Boost' -or $_.Service -match 'qcnpu'
      } | Select-Object -ExpandProperty Name
      if ($cimNpus) { $npus += $cimNpus }
    } catch {}
  }
  $npus = $npus | Select-Object -Unique

  $hasNvidia = ($gpus | Where-Object { $_ -match 'NVIDIA' }) -ne $null
  $hasSnapdragon = ($npus | Where-Object { $_ -match 'Hexagon|Qualcomm' }) -ne $null -or ($gpus | Where-Object { $_ -match 'Qualcomm|Adreno' }) -ne $null -or ($cpu | Where-Object { $_ -match 'Snapdragon|Qualcomm' }) -ne $null

  if ($hasNvidia) {
    $cudaAvailable = & $venvPython -c "import torch; print(torch.cuda.is_available())" 2>$null
    if ($cudaAvailable -ne 'True') {
      Write-Host "Detected NVIDIA GPU ($($gpus -join ', ')). Installing CUDA-enabled PyTorch (cu128)..." -ForegroundColor Cyan
      & $venvPython -m pip install --force-reinstall --default-timeout=1000 torch torchvision --index-url https://download.pytorch.org/whl/cu128
    } else {
      Write-Host "NVIDIA CUDA PyTorch already active." -ForegroundColor Green
    }
    $ortCudaAvailable = & $venvPython -c "import os, pathlib, torch, onnxruntime as ort; lib=pathlib.Path(torch.__file__).parent/'lib'; os.add_dll_directory(str(lib)) if lib.is_dir() and hasattr(os,'add_dll_directory') else None; print('CUDAExecutionProvider' in ort.get_available_providers())" 2>$null
    if ($ortCudaAvailable -ne 'True') {
      Write-Host "Installing ONNX Runtime GPU (CUDAExecutionProvider) for NVIDIA GPU..." -ForegroundColor Cyan
      & $venvPython -m pip uninstall -y onnxruntime 2>$null | Out-Null
      & $venvPython -m pip install --upgrade --default-timeout=1000 onnxruntime-gpu
    } else {
      Write-Host "ONNX Runtime CUDAExecutionProvider already active." -ForegroundColor Green
    }
  } elseif ($hasSnapdragon) {
    $npuTitle = if ($npus -and $npus.Count -gt 0) { ($npus -join ', ') } else { "Qualcomm Hexagon NPU (45 TOPS Neural Processing Engine)" }
    $gpuTitle = if ($gpus) { ($gpus -join ', ') } else { "Qualcomm Adreno GPU" }
    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host "  [HARDWARE DETECTED] Qualcomm Snapdragon X Elite Platform" -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Green
    if ($cpu) { Write-Host "  CPU: $cpu" -ForegroundColor Cyan }
    Write-Host "  GPU: $gpuTitle" -ForegroundColor Cyan
    Write-Host "  NPU: $npuTitle" -ForegroundColor Green
    Write-Host "`nEnsuring ONNX Runtime DirectML hardware acceleration is active..." -ForegroundColor Cyan
    & $venvPython -m pip install --default-timeout=1000 onnxruntime-directml
    Write-Host "DirectML hardware acceleration configured for Snapdragon GPU and NPU." -ForegroundColor Green
  } elseif ($npus) {
    Write-Host "Detected NPU ($($npus -join ', ')) and GPU ($($gpus -join ', ')). Ensuring DirectML is available..." -ForegroundColor Cyan
    & $venvPython -m pip install --default-timeout=1000 onnxruntime-directml 2>$null
  } else {
    Write-Host "Non-NVIDIA GPU/NPU detected ($($gpus -join ', ')). Ensuring ONNX Runtime DirectML is available..." -ForegroundColor Cyan
    & $venvPython -m pip install --default-timeout=1000 onnxruntime-directml 2>$null
  }
} catch {
  Write-Host "Hardware acceleration auto-detection skipped: $_" -ForegroundColor Yellow
}

# Filter out hardware-specific wheels already handled above so CPU packages from PyPI cannot overwrite CUDA/DirectML builds
Write-Host "Installing remaining dependencies from: $requirementsPath"
$effectiveReqPath = $requirementsPath
$tempReqPath = Join-Path $env:TEMP ("fvf_reqs_" + $PID + ".txt")
try {
  $reqLines = Get-Content -Path $requirementsPath
  $filteredLines = $reqLines | Where-Object {
    if ($hasNvidia -and $_ -match '^\s*(torch|torchvision|onnxruntime)\b') { return $false }
    if ((-not $hasNvidia) -and $_ -match '^\s*onnxruntime\b') { return $false }
    return $true
  }
  $utf8NoBomReq = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllLines($tempReqPath, $filteredLines, $utf8NoBomReq)
  $effectiveReqPath = $tempReqPath
} catch {}

try {
  & $venvPython -m pip install --default-timeout=1000 -r $effectiveReqPath
  if ($LASTEXITCODE -ne 0) {
    Write-Host "Warning: pip install exited with code $LASTEXITCODE. Some dependencies may not have installed." -ForegroundColor Yellow
  } else {
    Write-Host "Dependencies installed successfully." -ForegroundColor Green
  }
} finally {
  if ($tempReqPath -and (Test-Path $tempReqPath)) {
    Remove-Item -Force $tempReqPath -ErrorAction SilentlyContinue
  }
}

# Write a parenthesis-safe launcher shim in %LOCALAPPDATA%\FireVsFire\run_host.bat
# so browser Native Messaging works even if the user extracted into a folder like FireVsFire-NativeHost(1)
$shimDir = Join-Path $env:LOCALAPPDATA 'FireVsFire'
if (!(Test-Path $shimDir)) {
  New-Item -ItemType Directory -Force -Path $shimDir | Out-Null
}
$shimRunHostPath = Join-Path $shimDir 'run_host.bat'
$shimContent = "@echo off`r`n`"$venvPython`" -u -B `"$echoHostPath`"`r`nexit /b %errorlevel%`r`n"
$asciiNoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($shimRunHostPath, $shimContent, $asciiNoBom)
$effectiveHostPath = $shimRunHostPath

# Update Firefox manifest JSON
$manifest = Get-Content -Raw -Path $manifestPath | ConvertFrom-Json
if (-not $HostName) {
  $HostName = if ($manifest.name) { $manifest.name } else { 'com.aidetector.classifier' }
}
$manifest.name = $HostName
$allowedList = [System.Collections.Generic.List[string]]::new()
$allowedList.Add($resolvedExtensionId)
if (-not $allowedList.Contains('firevsfire@luckycowmoo.github.io')) {
  $allowedList.Add('firevsfire@luckycowmoo.github.io')
}
if (-not $allowedList.Contains('template@example.com')) {
  $allowedList.Add('template@example.com')
}
$manifest.allowed_extensions = $allowedList.ToArray()
$manifest.path = $effectiveHostPath
if ($manifest.PSObject.Properties.Name -contains 'arguments') {
  $manifest.PSObject.Properties.Remove('arguments')
}
$manifest.type = 'stdio'
$manifest.description = if ($manifest.description) { $manifest.description } else { 'Local AI classifier bridge (Firefox)' }
$json = $manifest | ConvertTo-Json -Depth 5
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, $json, $utf8NoBom)

# Register in HKCU for Firefox
$regKeyFirefox = "HKCU\Software\Mozilla\NativeMessagingHosts\$HostName"
Write-Host "Registering Firefox: $regKeyFirefox -> $manifestPath"
reg add $regKeyFirefox /ve /d "$manifestPath" /f | Out-Null

# Update Chrome/Chromium & Edge manifest JSON
$chromeManifestPath = Join-Path $scriptRoot 'manifest.chrome.json'
$edgeManifestPath = Join-Path $scriptRoot 'manifest.edge.json'
$resolvedChromeId = Resolve-ChromeExtensionId -ManifestPath $extensionManifestPath -ExplicitChromeId $ChromeExtensionId
$discoveredChromeIds = @(Discover-InstalledChromiumExtensionIds)
$chromeIds = [System.Collections.Generic.List[string]]::new()
foreach ($cid in (@($resolvedChromeId, 'edenejcphnkefnicbnfgeidiihhbiiaa', 'cmdmojmleokgadmlmanljfnodkklfjdh') + $discoveredChromeIds)) {
  if ($cid -and -not $chromeIds.Contains($cid)) {
    $chromeIds.Add($cid)
  }
}
$allowedChromeOrigins = [System.Collections.Generic.List[string]]::new()
foreach ($cid in $chromeIds) {
  $allowedChromeOrigins.Add("chrome-extension://$cid/")
}

if (Test-Path $chromeManifestPath) {
  $chromeManifest = Get-Content -Raw -Path $chromeManifestPath | ConvertFrom-Json
  $chromeManifest.name = $HostName
  $chromeManifest.path = $effectiveHostPath
  $chromeManifest.allowed_origins = $allowedChromeOrigins.ToArray()
  if ($chromeManifest.PSObject.Properties.Name -contains 'arguments') {
    $chromeManifest.PSObject.Properties.Remove('arguments')
  }
  $chromeManifest.type = 'stdio'
  $chromeManifest.description = 'Local AI classifier bridge (Chrome/Chromium)'
  $chromeJson = $chromeManifest | ConvertTo-Json -Depth 5
  [System.IO.File]::WriteAllText($chromeManifestPath, $chromeJson, $utf8NoBom)
}

# Generate / Update Microsoft Edge manifest JSON
$edgeManifest = [PSCustomObject]@{
  name = $HostName
  description = 'Local AI classifier bridge (Microsoft Edge)'
  path = $effectiveHostPath
  type = 'stdio'
  allowed_origins = $allowedChromeOrigins.ToArray()
}
$edgeJson = $edgeManifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($edgeManifestPath, $edgeJson, $utf8NoBom)

# Register in HKCU for Chrome, Edge, Brave, and Chromium/Opera/Vivaldi
$chromiumRegKeys = @(
  @{ Name = 'Chrome'; Key = "HKCU\Software\Google\Chrome\NativeMessagingHosts\$HostName"; Manifest = $chromeManifestPath },
  @{ Name = 'Edge'; Key = "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\$HostName"; Manifest = $edgeManifestPath },
  @{ Name = 'Brave'; Key = "HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$HostName"; Manifest = $chromeManifestPath },
  @{ Name = 'Chromium'; Key = "HKCU\Software\Chromium\NativeMessagingHosts\$HostName"; Manifest = $chromeManifestPath },
  @{ Name = 'Vivaldi'; Key = "HKCU\Software\Vivaldi\NativeMessagingHosts\$HostName"; Manifest = $chromeManifestPath }
)
foreach ($entry in $chromiumRegKeys) {
  Write-Host "Registering $($entry.Name): $($entry.Key) -> $($entry.Manifest)"
  reg add $entry.Key /ve /d "$($entry.Manifest)" /f | Out-Null
}

Write-Host "Done. Registered native messaging bridge for Firefox, Chrome, Edge, Brave, Opera, and Vivaldi."
Write-Host "Restart your browser, load the extension, and return to the onboarding tab."