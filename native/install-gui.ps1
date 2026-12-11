# Requires Windows PowerShell 5.1 or PowerShell 7+
param(
  [string]$HostName,
  [string]$ExtensionId,
  [string]$ChromeExtensionId,
  [string]$PythonPath
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace FireVsFireInstaller {
    public static class NativeUi {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("dwmapi.dll", PreserveSig = true)]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        public static void EnableHighDpi() {
            try {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                if (SetProcessDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) {
                    SetProcessDPIAware();
                }
            } catch {
                try { SetProcessDPIAware(); } catch {}
            }
        }

        public static void EnableDarkTitleBar(IntPtr hwnd) {
            if (hwnd == IntPtr.Zero) return;
            int useDark = 1;
            try { DwmSetWindowAttribute(hwnd, 20, ref useDark, sizeof(int)); } catch {}
            try { DwmSetWindowAttribute(hwnd, 19, ref useDark, sizeof(int)); } catch {}
        }
    }

    public class DarkCardPanel : System.Windows.Forms.Panel {
        public System.Drawing.Color BorderColor { get; set; }
        public DarkCardPanel() {
            this.DoubleBuffered = true;
            this.BorderColor = System.Drawing.Color.FromArgb(72, 54, 46);
        }
        protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
            base.OnPaint(e);
            using (var pen = new System.Drawing.Pen(this.BorderColor, 1f)) {
                e.Graphics.DrawRectangle(pen, 0, 0, this.Width - 1, this.Height - 1);
            }
        }
    }

    public class EmberProgressBar : System.Windows.Forms.Control {
        public double Percent { get; set; }
        public System.Drawing.Color TrackColor { get; set; }
        public System.Drawing.Color BorderColor { get; set; }
        public System.Drawing.Color StartColor { get; set; }
        public System.Drawing.Color EndColor { get; set; }

        public EmberProgressBar() {
            this.DoubleBuffered = true;
            this.SetStyle(
                System.Windows.Forms.ControlStyles.AllPaintingInWmPaint |
                System.Windows.Forms.ControlStyles.UserPaint |
                System.Windows.Forms.ControlStyles.OptimizedDoubleBuffer,
                true
            );
            this.Percent = 2.0;
            this.TrackColor = System.Drawing.Color.FromArgb(46, 34, 28);
            this.BorderColor = System.Drawing.Color.FromArgb(72, 54, 46);
            this.StartColor = System.Drawing.Color.FromArgb(255, 78, 24);
            this.EndColor = System.Drawing.Color.FromArgb(255, 128, 64);
        }

        protected override void OnPaint(System.Windows.Forms.PaintEventArgs e) {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using (var bg = new System.Drawing.SolidBrush(this.TrackColor)) {
                g.FillRectangle(bg, 0, 0, this.Width, this.Height);
            }
            double clamped = Math.Max(0.0, Math.Min(100.0, this.Percent));
            int fillW = (int)Math.Round((this.Width - 2) * (clamped / 100.0));
            if (fillW > 0 && this.Height > 2) {
                var rect = new System.Drawing.Rectangle(1, 1, fillW, this.Height - 2);
                using (var grad = new System.Drawing.Drawing2D.LinearGradientBrush(rect, this.StartColor, this.EndColor, 0f)) {
                    g.FillRectangle(grad, rect);
                }
            }
            using (var pen = new System.Drawing.Pen(this.BorderColor, 1f)) {
                g.DrawRectangle(pen, 0, 0, this.Width - 1, this.Height - 1);
            }
        }
    }

    public class ProcessRunner {
        private Process _proc;
        public readonly ConcurrentQueue<string> Lines = new ConcurrentQueue<string>();
        public volatile bool Exited = false;
        public volatile int ExitCode = -1;

        public void Start(string fileName, string arguments, string workingDir) {
            var psi = new ProcessStartInfo();
            psi.FileName = fileName;
            psi.Arguments = arguments;
            psi.WorkingDirectory = workingDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.EnvironmentVariables["FVF_GUI_MODE"] = "1";
            psi.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";

            _proc = new Process();
            _proc.StartInfo = psi;
            _proc.EnableRaisingEvents = true;
            _proc.OutputDataReceived += (s, e) => { if (e.Data != null) Lines.Enqueue(e.Data); };
            _proc.ErrorDataReceived += (s, e) => { if (e.Data != null) Lines.Enqueue(e.Data); };
            _proc.Exited += (s, e) => {
                try { ExitCode = _proc.ExitCode; } catch { ExitCode = 1; }
                Exited = true;
            };
            _proc.Start();
            _proc.BeginOutputReadLine();
            _proc.BeginErrorReadLine();
        }

        public int Pid {
            get {
                try { return _proc != null ? _proc.Id : -1; } catch { return -1; }
            }
        }
    }
}
"@ -ReferencedAssemblies System.dll, System.Drawing.dll, System.Windows.Forms.dll

[FireVsFireInstaller.NativeUi]::EnableHighDpi()

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptRoot
$installScript = Join-Path $scriptRoot 'install-firefox.ps1'

if (!(Test-Path $installScript)) {
  [System.Windows.Forms.MessageBox]::Show("Installer script not found:`n$installScript", 'Fire vs Fire Setup', 'OK', 'Error') | Out-Null
  exit 1
}

# Build child PowerShell command arguments preserving optional parameters
$psExe = (Get-Process -Id $PID).Path
if (-not $psExe) { $psExe = 'powershell.exe' }
$argList = [System.Collections.Generic.List[string]]::new()
$argList.Add('-NoProfile')
$argList.Add('-ExecutionPolicy')
$argList.Add('Bypass')
$argList.Add('-File')
$argList.Add(('"' + ($installScript -replace '"', '\"') + '"'))
if ($HostName) { $argList.Add('-HostName'); $argList.Add(('"' + ($HostName -replace '"', '\"') + '"')) }
if ($ExtensionId) { $argList.Add('-ExtensionId'); $argList.Add(('"' + ($ExtensionId -replace '"', '\"') + '"')) }
if ($ChromeExtensionId) { $argList.Add('-ChromeExtensionId'); $argList.Add(('"' + ($ChromeExtensionId -replace '"', '\"') + '"')) }
if ($PythonPath) { $argList.Add('-PythonPath'); $argList.Add(('"' + ($PythonPath -replace '"', '\"') + '"')) }
$psArgs = ($argList -join ' ')

# Colors matching Options Dark Ember palette
$bgColor      = [System.Drawing.Color]::FromArgb(25, 21, 20)
$surfaceColor = [System.Drawing.Color]::FromArgb(35, 30, 28)
$inputColor   = [System.Drawing.Color]::FromArgb(20, 16, 15)
$textColor    = [System.Drawing.Color]::FromArgb(244, 236, 232)
$mutedColor   = [System.Drawing.Color]::FromArgb(165, 152, 145)
$accentColor  = [System.Drawing.Color]::FromArgb(255, 78, 24)
$accentLight  = [System.Drawing.Color]::FromArgb(255, 128, 64)
$trackColor   = [System.Drawing.Color]::FromArgb(46, 34, 28)
$greenColor   = [System.Drawing.Color]::FromArgb(52, 211, 153)
$errorColor   = [System.Drawing.Color]::FromArgb(248, 113, 113)
$borderColor  = [System.Drawing.Color]::FromArgb(72, 54, 46)

$form = New-Object System.Windows.Forms.Form
$form.Text = 'Fire vs Fire — Setup'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.AutoScaleMode = 'None'
$form.BackColor = $bgColor
$form.ForeColor = $textColor
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9.5)

# Scale layout cleanly for current Windows DPI
$tmpG = $form.CreateGraphics()
$dpiScale = [Math]::Max(1.0, $tmpG.DpiX / 96.0)
$tmpG.Dispose()
function S { param([double]$px) return [int][Math]::Round($px * $dpiScale) }

$form.ClientSize = New-Object System.Drawing.Size((S 520), (S 265))

$icoPath = Join-Path $repoRoot 'icons\icon.ico'
if (Test-Path $icoPath) {
  try { $form.Icon = New-Object System.Drawing.Icon($icoPath) } catch {}
}

$form.Add_Shown({
  [FireVsFireInstaller.NativeUi]::EnableDarkTitleBar($form.Handle)
})

# Main card container
$card = New-Object FireVsFireInstaller.DarkCardPanel
$card.Location = New-Object System.Drawing.Point((S 16), (S 16))
$card.Size = New-Object System.Drawing.Size((S 488), (S 186))
$card.BackColor = $surfaceColor
$card.BorderColor = $borderColor
$form.Controls.Add($card)

$titleLbl = New-Object System.Windows.Forms.Label
$titleLbl.Text = 'Fire vs Fire Setup'
$titleLbl.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 12.5)
$titleLbl.ForeColor = $textColor
$titleLbl.Location = New-Object System.Drawing.Point((S 18), (S 14))
$titleLbl.Size = New-Object System.Drawing.Size((S 450), (S 26))
$card.Controls.Add($titleLbl)

$stageLbl = New-Object System.Windows.Forms.Label
$stageLbl.Text = 'Starting installer...'
$stageLbl.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 10)
$stageLbl.ForeColor = [System.Drawing.Color]::FromArgb(254, 215, 170)
$stageLbl.Location = New-Object System.Drawing.Point((S 18), (S 48))
$stageLbl.Size = New-Object System.Drawing.Size((S 450), (S 22))
$card.Controls.Add($stageLbl)

$subLbl = New-Object System.Windows.Forms.Label
$subLbl.Text = ''
$subLbl.Font = New-Object System.Drawing.Font('Segoe UI', 8.75)
$subLbl.ForeColor = $mutedColor
$subLbl.Location = New-Object System.Drawing.Point((S 18), (S 72))
$subLbl.Size = New-Object System.Drawing.Size((S 450), (S 20))
$card.Controls.Add($subLbl)

# Progress track state
$script:displayPct = 2.0
$script:stageFloorPct = 2.0
$script:stageCeilingPct = 8.0
$script:stageStartedAt = Get-Date
$script:installStartedAt = Get-Date
$script:pipBytesDownloadedMB = 0.0
$script:stagePipSteps = 0
$script:smoothedRate = 0.0
$script:lastEtaDisplayedSec = -1
$script:lastLogActivityAt = Get-Date
$script:isFinished = $false
$script:userCancelled = $false

$progressPanel = New-Object FireVsFireInstaller.EmberProgressBar
$progressPanel.Location = New-Object System.Drawing.Point((S 18), (S 102))
$progressPanel.Size = New-Object System.Drawing.Size((S 452), (S 16))
$progressPanel.TrackColor = $trackColor
$progressPanel.BorderColor = $borderColor
$progressPanel.StartColor = $accentColor
$progressPanel.EndColor = $accentLight
$card.Controls.Add($progressPanel)

$pctLbl = New-Object System.Windows.Forms.Label
$pctLbl.Text = '2%'
$pctLbl.Font = New-Object System.Drawing.Font('Segoe UI Semibold', 9)
$pctLbl.ForeColor = $textColor
$pctLbl.Location = New-Object System.Drawing.Point((S 18), (S 126))
$pctLbl.Size = New-Object System.Drawing.Size((S 70), (S 20))
$card.Controls.Add($pctLbl)

$etaLbl = New-Object System.Windows.Forms.Label
$etaLbl.Text = 'Estimating time remaining...'
$etaLbl.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$etaLbl.ForeColor = $mutedColor
$etaLbl.TextAlign = 'TopRight'
$etaLbl.Location = New-Object System.Drawing.Point((S 110), (S 126))
$etaLbl.Size = New-Object System.Drawing.Size((S 360), (S 20))
$card.Controls.Add($etaLbl)

$detailsBtn = New-Object System.Windows.Forms.LinkLabel
$detailsBtn.Text = '+ Show technical details'
$detailsBtn.LinkColor = $mutedColor
$detailsBtn.ActiveLinkColor = $accentLight
$detailsBtn.VisitedLinkColor = $mutedColor
$detailsBtn.LinkBehavior = 'HoverUnderline'
$detailsBtn.Font = New-Object System.Drawing.Font('Segoe UI', 8.5)
$detailsBtn.Location = New-Object System.Drawing.Point((S 18), (S 154))
$detailsBtn.Size = New-Object System.Drawing.Size((S 180), (S 20))
$card.Controls.Add($detailsBtn)

$actionBtn = New-Object System.Windows.Forms.Button
$actionBtn.Text = 'Cancel'
$actionBtn.FlatStyle = 'Flat'
$actionBtn.FlatAppearance.BorderColor = $borderColor
$actionBtn.BackColor = $surfaceColor
$actionBtn.ForeColor = $textColor
$actionBtn.Location = New-Object System.Drawing.Point((S 404), (S 214))
$actionBtn.Size = New-Object System.Drawing.Size((S 100), (S 34))
$form.Controls.Add($actionBtn)

$logBox = New-Object System.Windows.Forms.TextBox
$logBox.Multiline = $true
$logBox.ReadOnly = $true
$logBox.WordWrap = $true
$logBox.ScrollBars = 'Vertical'
$logBox.BackColor = $inputColor
$logBox.ForeColor = $mutedColor
$logBox.BorderStyle = 'FixedSingle'
$logBox.Font = New-Object System.Drawing.Font('Consolas', 8.25)
$logBox.Location = New-Object System.Drawing.Point((S 16), (S 212))
$logBox.Size = New-Object System.Drawing.Size((S 488), (S 178))
$logBox.Visible = $false
$form.Controls.Add($logBox)

$script:detailsExpanded = $false
function Set-DetailsExpanded {
  param([bool]$Expand)
  $script:detailsExpanded = $Expand
  $logBox.Visible = $Expand
  if ($Expand) {
    $detailsBtn.Text = '- Hide technical details'
    $form.ClientSize = New-Object System.Drawing.Size((S 520), (S 446))
    $actionBtn.Location = New-Object System.Drawing.Point((S 404), (S 400))
  } else {
    $detailsBtn.Text = '+ Show technical details'
    $form.ClientSize = New-Object System.Drawing.Size((S 520), (S 265))
    $actionBtn.Location = New-Object System.Drawing.Point((S 404), (S 214))
  }
}

$detailsBtn.Add_LinkClicked({
  Set-DetailsExpanded -Expand (-not $script:detailsExpanded)
})

function Stop-InstallerTree {
  $childPid = $script:runner.Pid
  if ($childPid -gt 0) {
    try {
      & taskkill.exe /PID $childPid /T /F 2>$null | Out-Null
    } catch {}
  }
}

$actionBtn.Add_Click({
  if ($script:isFinished) {
    $form.Close()
    return
  }
  $ans = [System.Windows.Forms.MessageBox]::Show(
    'Installation is still in progress. Stop setup now?',
    'Fire vs Fire Setup',
    'YesNo',
    'Question'
  )
  if ($ans -eq 'Yes') {
    $script:userCancelled = $true
    Stop-InstallerTree
    $form.Close()
  }
})

$form.Add_FormClosing({
  param($s, $e)
  if (-not $script:isFinished -and -not $script:userCancelled) {
    $ans = [System.Windows.Forms.MessageBox]::Show(
      'Installation is still in progress. Stop setup now?',
      'Fire vs Fire Setup',
      'YesNo',
      'Question'
    )
    if ($ans -ne 'Yes') {
      $e.Cancel = $true
      return
    }
    $script:userCancelled = $true
    Stop-InstallerTree
  }
})

function Format-EtaText {
  param([double]$Seconds)
  if ($Seconds -le 12) { return 'Less than 15 seconds remaining...' }
  $rounded = [int]([Math]::Ceiling($Seconds / 5.0) * 5)
  $mins = [int][Math]::Floor($rounded / 60)
  $secs = $rounded % 60
  if ($mins -ge 1) {
    return "About ${mins}m ${secs}s remaining"
  }
  return "About ${secs}s remaining"
}

$script:runner = New-Object FireVsFireInstaller.ProcessRunner
$script:runner.Start($psExe, $psArgs, $repoRoot)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({
  $line = $null
  $logBatch = [System.Text.StringBuilder]::new()
  while ($script:runner.Lines.TryDequeue([ref]$line)) {
    $script:lastLogActivityAt = Get-Date
    if ($line -match '^\[::FVF_STAGE::\](\d+)\|(-?\d+)\|(.+)$') {
      $nextPct = [double]$Matches[1]
      $ceilPct = [double]$Matches[2]
      $friendlyLabel = $Matches[3].Trim()
      if ($nextPct -gt $script:stageFloorPct) { $script:stageFloorPct = $nextPct }
      if ($nextPct -gt $script:displayPct) { $script:displayPct = $nextPct }
      $script:stageCeilingPct = if ($ceilPct -gt $nextPct) { $ceilPct } else { [Math]::Min(99.0, $nextPct + 5.0) }
      $script:stageStartedAt = Get-Date
      $script:stagePipSteps = 0
      $stageLbl.Text = $friendlyLabel
      continue
    }

    if ($line -ne '') {
      [void]$logBatch.AppendLine($line)
      # Parse pip download sizes cleanly to advance progress and update friendly caption
      if ($line -match 'Downloading\s+([^\s]+).*\(([0-9]+(?:\.[0-9]+)?)\s*(GB|MB|kB)\)') {
        $sizeVal = [double]$Matches[2]
        $unit = $Matches[3]
        $mb = if ($unit -eq 'GB') { $sizeVal * 1024.0 } elseif ($unit -eq 'MB') { $sizeVal } else { $sizeVal / 1024.0 }
        $script:pipBytesDownloadedMB += $mb
        $script:stagePipSteps += 1
        if ($script:pipBytesDownloadedMB -ge 1024.0) {
          $gbStr = [Math]::Round($script:pipBytesDownloadedMB / 1024.0, 2)
          $subLbl.Text = "Downloading AI runtime components ($gbStr GB queued)..."
        } elseif ($script:pipBytesDownloadedMB -ge 1.0) {
          $mbStr = [int][Math]::Round($script:pipBytesDownloadedMB)
          $subLbl.Text = "Downloading AI runtime components ($mbStr MB queued)..."
        }
      } elseif ($line -match 'Installing collected packages:') {
        $script:stagePipSteps += 4
        $span = $script:stageCeilingPct - $script:stageFloorPct
        $targetMin = $script:stageFloorPct + ($span * 0.78)
        if ($targetMin -gt $script:displayPct) { $script:displayPct = $targetMin }
        $subLbl.Text = 'Unpacking and configuring installed components...'
      } elseif ($line -match 'Collecting\s+') {
        $script:stagePipSteps += 1
      }
    }
  }

  if ($logBatch.Length -gt 0) {
    $logBox.AppendText($logBatch.ToString())
  }

  if (-not $script:isFinished) {
    $now = Get-Date
    $totalElapsed = ($now - $script:installStartedAt).TotalSeconds
    $stageElapsed = ($now - $script:stageStartedAt).TotalSeconds

    # Smooth monotonic interpolation inside active stage ceiling
    $span = [Math]::Max(0.0, ($script:stageCeilingPct - 1.2) - $script:stageFloorPct)
    if ($span -gt 0.5) {
      # Heavy download stages (span >= 15%) expect longer baseline (~75s); fast steps (~12s)
      $expectedSec = if ($span -ge 20) { 75.0 } elseif ($span -ge 10) { 35.0 } else { 12.0 }
      $timeFrac = 1.0 - [Math]::Exp(-$stageElapsed / $expectedSec)
      $pipBoost = [Math]::Min(0.85, $script:stagePipSteps * 0.04)
      $combinedFrac = [Math]::Min(0.95, ($timeFrac * 0.65) + ($pipBoost * 0.35))
      $targetPct = $script:stageFloorPct + ($span * $combinedFrac)
      if ($targetPct -gt $script:displayPct) {
        $script:displayPct = $script:displayPct + (($targetPct - $script:displayPct) * 0.35)
      }
    }

    $pctInt = [int][Math]::Min(99, [Math]::Floor($script:displayPct))
    $pctLbl.Text = "$pctInt%"

    if ($totalElapsed -ge 4.0 -and $script:displayPct -ge 5.0) {
      $instRate = $script:displayPct / $totalElapsed
      if ($script:smoothedRate -le 0.0) {
        $script:smoothedRate = $instRate
      } else {
        $script:smoothedRate = ($script:smoothedRate * 0.85) + ($instRate * 0.15)
      }
      if ($script:smoothedRate -gt 0.0005) {
        $remPct = [Math]::Max(0.0, 100.0 - $script:displayPct)
        $rawEta = $remPct / $script:smoothedRate
        if ($script:lastEtaDisplayedSec -lt 0) {
          $script:lastEtaDisplayedSec = $rawEta
        } else {
          $script:lastEtaDisplayedSec = ($script:lastEtaDisplayedSec * 0.8) + ($rawEta * 0.2)
        }
        $etaLbl.Text = Format-EtaText -Seconds $script:lastEtaDisplayedSec
      }
    }

    if ($script:runner.Exited) {
      $script:isFinished = $true
      $timer.Stop()
      if ($script:runner.ExitCode -eq 0) {
        $script:displayPct = 100.0
        $progressPanel.Percent = 100.0
        $progressPanel.StartColor = $greenColor
        $progressPanel.EndColor = [System.Drawing.Color]::FromArgb(16, 185, 129)
        $pctLbl.Text = '100%'
        $stageLbl.Text = 'Fire vs Fire is ready!'
        $stageLbl.ForeColor = $greenColor
        $subLbl.Text = 'You can close this window and return to your browser.'
        $etaLbl.Text = 'Completed'
        $actionBtn.Text = 'Done'
        $actionBtn.BackColor = $accentColor
        $actionBtn.FlatAppearance.BorderColor = $accentLight
      } else {
        $progressPanel.StartColor = $errorColor
        $progressPanel.EndColor = [System.Drawing.Color]::FromArgb(220, 38, 38)
        $stageLbl.Text = 'Setup ran into a problem'
        $stageLbl.ForeColor = $errorColor
        $subLbl.Text = 'Check the details below (an internet connection is required).'
        $etaLbl.Text = "Exit code $($script:runner.ExitCode)"
        $actionBtn.Text = 'Close'
        Set-DetailsExpanded -Expand $true
      }
    }
  }
  $progressPanel.Percent = $script:displayPct
  $progressPanel.Invalidate()
})
$timer.Start()

[void]$form.ShowDialog()
$timer.Dispose()
if ($script:runner -and -not $script:runner.Exited -and $script:userCancelled) {
  Stop-InstallerTree
}
if ($script:isFinished -and $script:runner.ExitCode -eq 0) {
  exit 0
}
exit $(if ($script:runner -and $script:runner.Exited) { $script:runner.ExitCode } else { 1 })
