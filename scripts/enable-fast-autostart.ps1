# Registers a zero-delay Windows Task Scheduler logon task for AI Usage Island
# so startup bypasses Explorer's ~10s HKCU\Run serialization delay.
# Prompts for normal Windows UAC elevation if not already elevated.
param(
  [string]$ExePath = '',
  [string]$TargetUser = '',
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$taskName = 'AIUsageIslandFastBoot'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (-not $TargetUser) {
  $TargetUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
}

# Verify administrator privilege; relaunch with standard Windows UAC prompt if needed.
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-TargetUser', "`"$TargetUser`"")
  if ($ExePath) { $argList += @('-ExePath', "`"$ExePath`"") }
  if ($NoPause) { $argList += '-NoPause' }
  Write-Host 'Requesting Windows UAC permission to register zero-delay logon task...'
  Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs
  exit 0
}

$targetExe = ''
$targetArgs = ''
$workDir = $repoRoot

if ($ExePath) {
  if (-not (Test-Path $ExePath)) {
    throw "Specified executable not found: $ExePath"
  }
  $targetExe = (Resolve-Path $ExePath).Path
  $workDir = Split-Path -Parent $targetExe
} else {
  $unpackedExe = Join-Path $repoRoot 'dist\win-unpacked\AI Usage Island.exe'
  $devElectron = Join-Path $repoRoot 'node_modules\electron\dist\electron.exe'
  if (Test-Path $unpackedExe) {
    $targetExe = $unpackedExe
    $workDir = Split-Path -Parent $unpackedExe
  } elseif (Test-Path $devElectron) {
    $targetExe = $devElectron
    $targetArgs = "`"$repoRoot`""
  } else {
    throw 'Could not locate packaged AI Usage Island.exe or node_modules\electron\dist\electron.exe.'
  }
}

$action = if ($targetArgs) {
  New-ScheduledTaskAction -Execute $targetExe -Argument $targetArgs -WorkingDirectory $workDir
} else {
  New-ScheduledTaskAction -Execute $targetExe -WorkingDirectory $workDir
}

$userId = $TargetUser
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principalTask = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Seconds 0)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principalTask `
  -Settings $settings `
  -Description 'Zero-delay logon startup for AI Usage Island' `
  -Force | Out-Null

# Remove duplicate slow HKCU\Run entries for this app so it does not launch twice.
$runKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Test-Path $runKey) {
  $props = (Get-ItemProperty $runKey).PSObject.Properties
  foreach ($p in $props) {
    if ($p.Name -in @('electron.app.Electron', 'electron.app.AI Usage Island', 'AI Usage Island', 'ai-usage-island') -or
        ([string]$p.Value -like '*ai-usage-island*' -or [string]$p.Value -like '*AI Usage Island*')) {
      Remove-ItemProperty -Path $runKey -Name $p.Name -ErrorAction SilentlyContinue
      Write-Host "Removed duplicate HKCU\Run entry: $($p.Name)"
    }
  }
}

Write-Host "Success! Zero-delay logon task '$taskName' registered."
Write-Host "Target: $targetExe $targetArgs"
if (-not $NoPause) {
  Read-Host 'Press Enter to close'
}
