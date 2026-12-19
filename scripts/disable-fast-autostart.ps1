# Removes the AIUsageIslandFastBoot Windows Task Scheduler logon task.
param(
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$taskName = 'AIUsageIslandFastBoot'

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  if ($NoPause) { $argList += '-NoPause' }
  Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs
  exit 0
}

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
  Write-Host "Removed scheduled task '$taskName'."
} else {
  Write-Host "Scheduled task '$taskName' is not currently registered."
}

if (-not $NoPause) {
  Read-Host 'Press Enter to close'
}
