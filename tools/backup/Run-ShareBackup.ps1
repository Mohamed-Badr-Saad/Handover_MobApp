<#
  Plant Handover - monthly backup of the ONLINE database into the company file share.
  (Started by the scheduled task that Install-ShareBackupTask.ps1 creates.)

  Each run saves two zips in the Backups folder on the share:
    Plant_Handover_LOCAL_HandoverData_<date>.zip  - for the local (shared-folder) app:
        unzip, then in the local app click "Choose folder" and pick the HandoverData_... folder.
    Plant_Handover_ONLINE_backup_<date>.zip       - plant-handover-backup.json + attachments:
        unzip, then in the online app: Administration > Shared folder > Import > choose the folder.
  Every backup is kept (set -Keep N to keep only the newest N of each). A line is written to
  backup-log.txt in the same folder; on failure a "LAST BACKUP FAILED.txt" note appears there.

  Test by hand:  powershell -ExecutionPolicy Bypass -File .\Run-ShareBackup.ps1
#>
param(
  [string]$Destination = '\\rb.win2k.dom\shares\i-DepShares-2\Instrument\GENERAL\Handover\HANDOVER DATABASE\handover recording\Handover Tool\Backups',
  [int]$Keep = 0                  # 0 = keep every backup
)

$ErrorActionPreference = 'Stop'
$repo     = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$runner   = Join-Path $repo 'tools\online-backup.mjs'
$credFile = Join-Path $env:LOCALAPPDATA 'PlantHandoverBackup\login.xml'

function Write-Log([string]$text) {
  try {
    $line = (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $text
    Add-Content -Path (Join-Path $Destination 'backup-log.txt') -Value $line -Encoding UTF8
    Write-Host $line
  } catch { Write-Host $text }
}

$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
$work  = Join-Path $env:TEMP ('PlantHandoverShareBackup_' + $stamp)
$flag  = Join-Path $Destination 'LAST BACKUP FAILED.txt'
$exit  = 1

try {
  if (-not (Test-Path -LiteralPath $credFile)) { throw 'No saved sign-in. Run Install-ShareBackupTask.ps1 first.' }
  if (-not (Test-Path -LiteralPath $runner)) { throw "Cannot find $runner - keep this folder inside the mobile-pwa repo." }
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { throw 'Node.js was not found. Install it from nodejs.org.' }
  try { New-Item -ItemType Directory -Force -Path $Destination | Out-Null }
  catch { throw "Cannot reach the backup folder on the share: $Destination (not on the company network?)" }

  $cred = Import-Clixml -Path $credFile          # only this Windows user can read it (DPAPI)
  $env:HANDOVER_BACKUP_NAME = $cred.UserName
  $env:HANDOVER_BACKUP_PASSWORD = $cred.GetNetworkCredential().Password

  New-Item -ItemType Directory -Force -Path $work | Out-Null
  $ErrorActionPreference = 'Continue'            # node writing progress to stderr is not an error
  $output = & $node.Source $runner $work 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  Remove-Item Env:\HANDOVER_BACKUP_PASSWORD -ErrorAction SilentlyContinue
  $output | ForEach-Object { Write-Host $_ }
  if ($code -ne 0) {
    $why = ($output | Where-Object { $_ -match 'FAILED|ERROR' } | Select-Object -First 3) -join ' | '
    if (-not $why) { $why = ($output | Select-Object -Last 2) -join ' | ' }
    throw "Export did not finish: $why"
  }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $made = @()
  $pairs = @(
    @{ Folder = 'HandoverData_*';          Zip = 'Plant_Handover_LOCAL_HandoverData_' },
    @{ Folder = 'Plant_Handover_backup_*'; Zip = 'Plant_Handover_ONLINE_backup_' }
  )
  foreach ($p in $pairs) {
    $folder = Get-ChildItem -LiteralPath $work -Directory -Filter $p.Folder | Select-Object -First 1
    if (-not $folder) { throw ('Missing export folder ' + $p.Folder) }
    $tmpRoot = Join-Path $work ('zip_' + $folder.Name)                 # zip with the folder inside
    New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null
    Move-Item -LiteralPath $folder.FullName -Destination $tmpRoot
    $localZip = Join-Path $work ($p.Zip + $stamp + '.zip')
    [System.IO.Compression.ZipFile]::CreateFromDirectory($tmpRoot, $localZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    $destZip = Join-Path $Destination ($p.Zip + $stamp + '.zip')
    Copy-Item -LiteralPath $localZip -Destination $destZip -Force      # copy to the share in one step
    $made += ((Split-Path $destZip -Leaf) + ' (' + [math]::Round((Get-Item -LiteralPath $destZip).Length / 1MB, 1) + ' MB)')

    if ($Keep -gt 0) {
      $old = Get-ChildItem -LiteralPath $Destination -Filter ($p.Zip + '*.zip') |
             Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
      foreach ($f in $old) { Remove-Item -LiteralPath $f.FullName -Force; Write-Log ('Removed old backup ' + $f.Name) }
    }
  }

  Write-Log ('OK     ' + ($made -join ', '))
  if (Test-Path -LiteralPath $flag) { Remove-Item -LiteralPath $flag -Force }
  $exit = 0
}
catch {
  Write-Log ('FAILED ' + $_.Exception.Message)
  try {
    Set-Content -Path $flag -Encoding UTF8 -Value @(
      ('The Plant Handover backup failed on ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') + '.'),
      ('Reason: ' + $_.Exception.Message),
      'If the password was changed: run Install-ShareBackupTask.ps1 again.',
      'Details are in backup-log.txt.')
  } catch { }
}
finally {
  Remove-Item Env:\HANDOVER_BACKUP_PASSWORD -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
exit $exit
