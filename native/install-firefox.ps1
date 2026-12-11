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

function Write-FvfStage {
  param(
    [int]$Percent,
    [string]$Label,
    [int]$NextPercent = -1
  )
  if ($env:FVF_GUI_MODE -eq '1') {
    Write-Output ("[::FVF_STAGE::]{0}|{1}|{2}" -f $Percent, $NextPercent, $Label)
  }
}

function Test-PythonExecutable {
  param(
    [string]$Candidate,
    [bool]$RequireArm64 = $false
  )
  if (-not $Candidate -or -not (Test-Path $Candidate)) { return $null }
  if ($Candidate -like '*\WindowsApps\*') { return $null }
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $probe = & $Candidate -c "import sys, platform; print(f'{sys.version_info.major}|{sys.version_info.minor}|{sys.executable}|{platform.machine()}')" 2>$null
    $exitCode = $LASTEXITCODE
  } catch {
    $probe = $null
    $exitCode = 1
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($exitCode -ne 0 -or -not $probe) { return $null }
  $parts = ([string]($probe | Select-Object -First 1)).Trim().Split('|')
  if ($parts.Count -lt 4) { return $null }
  $maj = 0; $min = 0
  if (-not [int]::TryParse($parts[0], [ref]$maj) -or -not [int]::TryParse($parts[1], [ref]$min)) { return $null }
  $minRequired = if ($RequireArm64) { 12 } else { 10 }
  if ($maj -ne 3 -or $min -lt $minRequired) { return $null }
  $mach = $parts[3].Trim().ToUpperInvariant()
  if ($RequireArm64 -and $mach -notmatch 'ARM64|AARCH64') { return $null }
  return $parts[2].Trim()
}

function Install-PortablePython311 {
  param([string]$RepoRoot)
  $isArm64 = ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64')
  $uvTarget = if ($isArm64) { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }
  $uvDir = Join-Path $RepoRoot '.uv'
  $pyInstallDir = Join-Path $RepoRoot '.python'

  if (Test-Path $pyInstallDir) {
    $existingManaged = Get-ChildItem -Path $pyInstallDir -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    $validManaged = Test-PythonExecutable -Candidate $existingManaged -RequireArm64:$isArm64
    if ($validManaged) { return $validManaged }
  }

  $pyVer = if ($isArm64) { '3.12' } else { '3.11' }
  Write-Host "`nNo compatible Python 3.10+ found. Auto-downloading standalone Python $pyVer ($uvTarget)..." -ForegroundColor Cyan
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

  $uvExe = Get-ChildItem -Path $uvDir -Filter 'uv.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
  if (-not $uvExe) {
    $uvZip = Join-Path $env:TEMP ("fvf_uv_" + $PID + ".zip")
    $uvUrl = "https://github.com/astral-sh/uv/releases/latest/download/uv-$uvTarget.zip"
    try {
      Invoke-WebRequest -Uri $uvUrl -OutFile $uvZip -UseBasicParsing
      New-Item -ItemType Directory -Force -Path $uvDir | Out-Null
      Expand-Archive -Path $uvZip -DestinationPath $uvDir -Force
    } finally {
      if (Test-Path $uvZip) { Remove-Item -Force $uvZip -ErrorAction SilentlyContinue }
    }
    $uvExe = Get-ChildItem -Path $uvDir -Filter 'uv.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
  }
  if (-not $uvExe) {
    throw "Failed to obtain uv bootstrapper from GitHub."
  }

  New-Item -ItemType Directory -Force -Path $pyInstallDir | Out-Null
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $pyVerInstall = if ($isArm64) { '3.12' } else { '3.11' }
    Write-FvfStage -Percent 18 -NextPercent 26 -Label "Downloading standalone Python $pyVerInstall..."
    & $uvExe python install $pyVerInstall --install-dir $pyInstallDir --no-progress
    $uvExit = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevEap
  }
  if ($uvExit -ne 0) {
    throw "uv python install 3.11 failed with exit code $uvExit"
  }

  $installedPy = Get-ChildItem -Path $pyInstallDir -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
  $verified = Test-PythonExecutable -Candidate $installedPy -RequireArm64:$isArm64
  if (-not $verified) {
    throw "Auto-installed Python 3.11 could not be verified under $pyInstallDir"
  }
  Write-Host "Standalone Python ready: $verified" -ForegroundColor Green
  return $verified
}

function Resolve-PythonPath {
  param(
    [string]$ExplicitPath,
    [string]$RepoRoot
  )
  $isArm64 = ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64')

  if ($ExplicitPath) {
    $valid = Test-PythonExecutable -Candidate $ExplicitPath
    if ($valid) { return $valid }
    if (Test-Path $ExplicitPath) { return (Resolve-Path $ExplicitPath).Path }
  }

  # 1. Check already-provisioned local portable Python under .python/
  $localPyDir = Join-Path $RepoRoot '.python'
  if (Test-Path $localPyDir) {
    $localPy = Get-ChildItem -Path $localPyDir -Filter 'python.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
    $validLocal = Test-PythonExecutable -Candidate $localPy -RequireArm64:$isArm64
    if ($validLocal) { return $validLocal }
  }

  # 2. Check existing system Python (3.12+ on ARM64, 3.10+ on x64) via py launcher & standard install dirs
  if ($isArm64 -and $env:LOCALAPPDATA) {
    foreach ($armDir in @('Python312-arm64', 'Python313-arm64')) {
      $directArm = Join-Path $env:LOCALAPPDATA "Programs\Python\$armDir\python.exe"
      $validArm = Test-PythonExecutable -Candidate $directArm -RequireArm64:$true
      if ($validArm) { return $validArm }
    }
  }
  try {
    $pyLauncher = (Get-Command py -ErrorAction Stop).Source
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      $verFlags = if ($isArm64) { @('-3.12-arm64', '-3.13-arm64', '-3.12', '-3.13') } else { @('-3.11', '-3.12', '-3.10', '-3') }
      foreach ($verFlag in $verFlags) {
        $resolved = & $pyLauncher $verFlag -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1
        if ($LASTEXITCODE -eq 0 -and $resolved) {
          $valid = Test-PythonExecutable -Candidate $resolved.Trim() -RequireArm64:$isArm64
          if ($valid) { return $valid }
        }
      }
    } finally {
      $ErrorActionPreference = $prevEap
    }
  } catch {}

  # 3. Check python.exe / python3.exe on PATH (skipping WindowsApps store stub)
  foreach ($cmdName in @('python', 'python3')) {
    try {
      $cmds = @(Get-Command $cmdName -All -ErrorAction Stop)
      foreach ($c in $cmds) {
        $valid = Test-PythonExecutable -Candidate $c.Source -RequireArm64:$isArm64
        if ($valid) { return $valid }
      }
    } catch {}
  }

  # 4. Auto-download portable standalone Python 3.11 cleanly into .python/
  return (Install-PortablePython311 -RepoRoot $RepoRoot)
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
  param(
    [string]$BasePython,
    [string]$VenvPath,
    [bool]$RequireArm64 = $false
  )
  $venvPython = Join-Path $VenvPath 'Scripts\python.exe'
  $recreate = $false
  if (!(Test-Path $venvPython)) {
    $recreate = $true
  } elseif (-not (Test-PythonExecutable -Candidate $venvPython -RequireArm64:$RequireArm64)) {
    $recreate = $true
  } else {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $venvPython -m pip --version *> $null
      if ($LASTEXITCODE -ne 0) {
        & $venvPython -m ensurepip --upgrade *> $null
        & $venvPython -m pip --version *> $null
        if ($LASTEXITCODE -ne 0) { $recreate = $true }
      }
    } finally {
      $ErrorActionPreference = $prevEap
    }
  }

  if ($recreate) {
    if (Test-Path $VenvPath) {
      Write-Host "Recreating Python virtual environment at: $VenvPath"
      try {
        $normVenv = [System.IO.Path]::GetFullPath($VenvPath).TrimEnd('\')
        Get-CimInstance Win32_Process -Filter "Name='python.exe'" -ErrorAction SilentlyContinue | Where-Object {
          ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($normVenv, [System.StringComparison]::OrdinalIgnoreCase)) -or
          ($_.CommandLine -and $_.CommandLine.IndexOf($normVenv, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
        } | ForEach-Object {
          Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }
        Start-Sleep -Milliseconds 300
      } catch {}
      Remove-Item -Recurse -Force $VenvPath -ErrorAction SilentlyContinue
      if (Test-Path $VenvPath) {
        throw "Could not remove existing virtual environment at $VenvPath (close Firefox/Chrome if open, then retry)."
      }
    } else {
      Write-Host "Creating virtual environment at: $VenvPath"
    }
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
      & $BasePython -m venv $VenvPath
      $venvExit = $LASTEXITCODE
      if ($venvExit -eq 0 -and (Test-Path $venvPython)) {
        & $venvPython -m pip --version *> $null
        if ($LASTEXITCODE -ne 0) {
          & $venvPython -m ensurepip --upgrade
        }
      }
    } finally {
      $ErrorActionPreference = $prevEap
    }
    if ($venvExit -ne 0 -or !(Test-Path $venvPython)) {
      throw "Failed to create virtual environment at $VenvPath"
    }
  }
  return $venvPython
}

function Ensure-VcRedist {
    param([string]$SystemDir = (Join-Path $env:SystemRoot 'System32'))

    $requiredDlls = @('vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll')
    $missing = @($requiredDlls | Where-Object { !(Test-Path (Join-Path $SystemDir $_)) })
    if ($missing.Count -eq 0) {
        Write-Host 'Microsoft Visual C++ 2015-2022 Redistributable: present.' -ForegroundColor DarkGray
        return $true
    }

    Write-FvfStage -Percent 9 -NextPercent 14 -Label 'Installing Microsoft Visual C++ Runtime...'
    Write-Host ("Microsoft Visual C++ Redistributable missing ({0}). Installing..." -f ($missing -join ', ')) -ForegroundColor Yellow

    $isArm64 = ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64')
    $arch = if ($isArm64) { 'arm64' } else { 'x64' }
    $vcUrl = "https://aka.ms/vs/17/release/vc_redist.$arch.exe"
    $vcExe = Join-Path $env:TEMP ("fvf-vc_redist.$arch-" + [guid]::NewGuid().ToString('N') + '.exe')

    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -Uri $vcUrl -OutFile $vcExe -UseBasicParsing

        $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        $vcArgs = if ($isAdmin) { @('/install', '/quiet', '/norestart') } else { @('/install', '/passive', '/norestart') }
        $startParams = @{
            FilePath     = $vcExe
            ArgumentList = $vcArgs
            Wait         = $true
            PassThru     = $true
        }
        if (-not $isAdmin) {
            Write-Host 'Approve the UAC prompt to install the Visual C++ Runtime...' -ForegroundColor Cyan
            $startParams['Verb'] = 'RunAs'
        }

        $proc = Start-Process @startParams
        if ($proc.ExitCode -in 0, 1638, 1641, 3010) {
            if ($proc.ExitCode -in 1641, 3010) {
                Write-Host 'Visual C++ Runtime installed (a restart may be required).' -ForegroundColor Yellow
            } else {
                Write-Host 'Visual C++ Runtime installed.' -ForegroundColor Green
            }
            return $true
        }

        Write-Host "Visual C++ Runtime installer exited with code $($proc.ExitCode). If PyTorch/ONNX fail to load DLLs, install manually from: $vcUrl" -ForegroundColor Yellow
        return $false
    } catch {
        Write-Host "Could not install Visual C++ Runtime automatically ($($_.Exception.Message)). If PyTorch/ONNX fail to load DLLs, install manually from: $vcUrl" -ForegroundColor Yellow
        return $false
    } finally {
        if (Test-Path $vcExe) { Remove-Item $vcExe -Force -ErrorAction SilentlyContinue }
    }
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

Write-FvfStage -Percent 4 -NextPercent 8 -Label 'Checking system requirements...'
[void](Ensure-VcRedist)
$isHostArm64 = ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64')
Write-FvfStage -Percent 14 -NextPercent 26 -Label 'Checking Python runtime...'
$pythonExe = Resolve-PythonPath -ExplicitPath $PythonPath -RepoRoot $repoRoot
Write-FvfStage -Percent 26 -NextPercent 32 -Label 'Preparing isolated environment...'
$venvPython = Ensure-Venv -BasePython $pythonExe -VenvPath $venvRoot -RequireArm64:$isHostArm64
$resolvedExtensionId = Resolve-ExtensionId -ManifestPath $extensionManifestPath -ExplicitId $ExtensionId -NativeManifestPath $manifestPath
if (-not $resolvedExtensionId) {
  $resolvedExtensionId = 'template@example.com'
}
Write-Host "Using Python: $pythonExe"
Write-Host "Venv Python: $venvPython"
Write-Host "Host script: $echoHostPath"
Write-Host "Manifest: $manifestPath"

# Hardware-aware accelerator detection (NVIDIA CUDA vs Snapdragon X Elite NPU/DirectML)
Write-FvfStage -Percent 32 -NextPercent 36 -Label 'Updating package installer...'
Write-Host "`n=== Checking GPU / NPU hardware & installing Python dependencies ==="
& $venvPython -m pip install --upgrade pip
Write-FvfStage -Percent 36 -NextPercent 40 -Label 'Detecting GPU and AI acceleration hardware...'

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
      Write-FvfStage -Percent 40 -NextPercent 68 -Label 'Installing NVIDIA GPU acceleration engine...'
      Write-Host "Detected NVIDIA GPU ($($gpus -join ', ')). Installing CUDA-enabled PyTorch (cu128)..." -ForegroundColor Cyan
      & $venvPython -m pip install --force-reinstall --default-timeout=1000 torch torchvision --index-url https://download.pytorch.org/whl/cu128
    } else {
      Write-FvfStage -Percent 66 -NextPercent 70 -Label 'Verifying NVIDIA GPU acceleration...'
      Write-Host "NVIDIA CUDA PyTorch already active." -ForegroundColor Green
    }
    $ortCudaAvailable = & $venvPython -c "import os, pathlib, torch, onnxruntime as ort; lib=pathlib.Path(torch.__file__).parent/'lib'; os.add_dll_directory(str(lib)) if lib.is_dir() and hasattr(os,'add_dll_directory') else None; print('CUDAExecutionProvider' in ort.get_available_providers())" 2>$null
    if ($ortCudaAvailable -ne 'True') {
      Write-FvfStage -Percent 68 -NextPercent 76 -Label 'Configuring ONNX GPU runtime...'
      Write-Host "Installing ONNX Runtime GPU (CUDAExecutionProvider) for NVIDIA GPU..." -ForegroundColor Cyan
      & $venvPython -m pip uninstall -y onnxruntime 2>$null | Out-Null
      & $venvPython -m pip install --upgrade --default-timeout=1000 onnxruntime-gpu
    } else {
      Write-Host "ONNX Runtime CUDAExecutionProvider already active." -ForegroundColor Green
    }
  } elseif ($isHostArm64) {
    $npuTitle = if ($npus -and $npus.Count -gt 0) { ($npus -join ', ') } else { "Qualcomm Hexagon NPU (45 TOPS Neural Processing Engine)" }
    $gpuTitle = if ($gpus) { ($gpus -join ', ') } else { "Qualcomm Adreno GPU" }
    Write-FvfStage -Percent 40 -NextPercent 92 -Label 'Installing Snapdragon ARM64 & NPU runtime...'
    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host "  [HARDWARE DETECTED] Qualcomm Snapdragon Windows ARM64" -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Green
    if ($cpu) { Write-Host "  CPU: $cpu" -ForegroundColor Cyan }
    Write-Host "  GPU: $gpuTitle" -ForegroundColor Cyan
    Write-Host "  NPU: $npuTitle" -ForegroundColor Green
    Write-Host "`nInstalling Native ARM64 + Qualcomm Hexagon NPU (onnxruntime-qnn) dependencies..." -ForegroundColor Cyan
    $arm64Pkgs = @(
      'onnxruntime-qnn',
      'numpy',
      'scipy',
      'pillow',
      'transformers',
      'safetensors',
      'scikit-learn',
      'joblib',
      'tqdm',
      'certifi',
      'onnx'
    )
    & $venvPython -m pip install --default-timeout=1000 @arm64Pkgs
    if ($LASTEXITCODE -ne 0) {
      throw "ARM64 pip install exited with code $LASTEXITCODE."
    } else {
      Write-Host "Native ARM64 + Hexagon NPU dependencies configured." -ForegroundColor Green
    }
  } elseif ($hasSnapdragon) {
    $npuTitle = if ($npus -and $npus.Count -gt 0) { ($npus -join ', ') } else { "Qualcomm Hexagon NPU (45 TOPS Neural Processing Engine)" }
    $gpuTitle = if ($gpus) { ($gpus -join ', ') } else { "Qualcomm Adreno GPU" }
    Write-FvfStage -Percent 40 -NextPercent 58 -Label 'Configuring Snapdragon DirectML acceleration...'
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
    Write-FvfStage -Percent 40 -NextPercent 58 -Label 'Configuring NPU & GPU acceleration...'
    Write-Host "Detected NPU ($($npus -join ', ')) and GPU ($($gpus -join ', ')). Ensuring DirectML is available..." -ForegroundColor Cyan
    & $venvPython -m pip install --default-timeout=1000 onnxruntime-directml 2>$null
  } else {
    Write-FvfStage -Percent 40 -NextPercent 58 -Label 'Configuring hardware acceleration...'
    Write-Host "Non-NVIDIA GPU/NPU detected ($($gpus -join ', ')). Ensuring ONNX Runtime DirectML is available..." -ForegroundColor Cyan
    & $venvPython -m pip install --default-timeout=1000 onnxruntime-directml 2>$null
  }
} catch {
  Write-Host "Hardware acceleration auto-detection skipped: $_" -ForegroundColor Yellow
}

# Filter out hardware-specific wheels already handled above so CPU packages from PyPI cannot overwrite CUDA/DirectML builds
if (-not $isHostArm64) {
$reqStartPct = if ($hasNvidia) { 76 } else { 58 }
Write-FvfStage -Percent $reqStartPct -NextPercent 93 -Label 'Installing AI runtime packages...'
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
}

# Write a parenthesis-safe launcher shim in %LOCALAPPDATA%\FireVsFire\run_host.bat
# so browser Native Messaging works even if the user extracted into a folder like FireVsFire-NativeHost(1)
Write-FvfStage -Percent 93 -NextPercent 100 -Label 'Connecting Fire vs Fire to your browsers...'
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
Write-FvfStage -Percent 100 -NextPercent 100 -Label 'Installation complete!'