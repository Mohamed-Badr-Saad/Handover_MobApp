<#
  Sets up the monthly backup of the ONLINE Plant Handover database into the company
  file share (so the whole team can open it). No admin rights, no Microsoft cloud.
  Run once in PowerShell, from this folder:

    powershell -ExecutionPolicy Bypass -File .\Install-ShareBackupTask.ps1

  Options:
    -Destination "<\\server\share\...\Backups>"   where to save (default: the Handover Tool\Backups folder)
    -Day 1            day of the month (1-28, default 1)
    -Time 10:00       time of day (default 10:00, a work hour so the PC is on)
    -Keep 0           keep every backup (set e.g. 24 to keep only the newest 24 of each)
    -NoTest           do not run a backup straight away
    -Remove           delete the scheduled backup and the saved sign-in

  It asks for an ADMINISTRATOR of the app (name exactly as on the sign-in list - e.g.
  Backup Service - and password). They are saved encrypted for your Windows account only.
  Re-run this if that password ever changes.
#>
param(
  [string]$Destination = '\\rb.win2k.dom\shares\i-DepShares-2\Instrument\GENERAL\Handover\HANDOVER DATABASE\handover recording\Handover Tool\Backups',
  [ValidateRange(1, 28)][int]$Day = 1,
  [string]$Time = '10:00',
  [int]$Keep = 0,
  [switch]$NoTest,
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$taskName  = 'Plant Handover backup to share'
$credDir   = Join-Path $env:LOCALAPPDATA 'PlantHandoverBackup'
$credFile  = Join-Path $credDir 'login.xml'
$runScript = Join-Path $PSScriptRoot 'Run-ShareBackup.ps1'

if ($Remove) {
  Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $credFile) { Remove-Item -LiteralPath $credFile -Force }
  Write-Host "Removed the scheduled backup and the saved sign-in."
  exit 0
}
if (-not (Test-Path -LiteralPath $runScript)) { throw 'Run-ShareBackup.ps1 must be in the same folder as this file.' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js was not found. Install it from nodejs.org, then run this again.' }
$at = [datetime]::ParseExact($Time, 'HH:mm', $null)

# 1. who signs in (an app administrator) - saved encrypted for this Windows user only (DPAPI)
Write-Host ''
Write-Host 'Enter an ADMINISTRATOR of Plant Handover: the name exactly as on the sign-in list, and the password.'
$cred = Get-Credential -Message 'Plant Handover administrator (name as on the sign-in list)'
if (-not $cred) { throw 'Cancelled.' }
New-Item -ItemType Directory -Force -Path $credDir | Out-Null
$cred | Export-Clixml -Path $credFile
Write-Host "Saved sign-in for $($cred.UserName)."

# 2. the monthly task
function Esc([string]$s) { return [System.Security.SecurityElement]::Escape($s) }
$user  = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$start = (Get-Date -Day $Day -Hour $at.Hour -Minute $at.Minute -Second 0).ToString('yyyy-MM-ddTHH:mm:ss')
$months = ('January','February','March','April','May','June','July','August','September','October','November','December' |
           ForEach-Object { "<$_/>" }) -join ''
$taskArgs = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $runScript + '" -Destination "' + $Destination + '" -Keep ' + $Keep
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Exports the online Plant Handover database (a HandoverData copy for the local app and an online backup) into the company file share. Created by Install-ShareBackupTask.ps1.</Description>
  </RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>$start</StartBoundary>
      <Enabled>true</Enabled>
      <ScheduleByMonth>
        <DaysOfMonth><Day>$Day</Day></DaysOfMonth>
        <Months>$months</Months>
      </ScheduleByMonth>
    </CalendarTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>$(Esc $user)</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT3H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>$(Esc $taskArgs)</Arguments>
      <WorkingDirectory>$(Esc $PSScriptRoot)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
Register-ScheduledTask -TaskName $taskName -Xml $xml -Force | Out-Null
Write-Host ("Scheduled: '" + $taskName + "' - day " + $Day + " of every month at " + $Time +
            " (if the PC is off then, it runs the next time it is on).")
Write-Host ("Backups go to: " + $Destination)

# 3. first backup now
if (-not $NoTest) {
  Write-Host ''
  Write-Host 'Making the first backup now (this can take a few minutes)...'
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runScript -Destination $Destination -Keep $Keep
  if ($LASTEXITCODE -eq 0) { Write-Host 'Done - check the Backups folder on the share.' }
  else { Write-Host 'The test backup failed - see the message above, fix it, and run this again.' }
}
