# Plant Handover - how to set up the monthly backup on a PC

Both procedures use the SAME script (tools\backup\Install-ShareBackupTask.ps1).
Only -Destination differs: a network path for the share, or the synced OneDrive
folder for SharePoint. Runs on the 1st of each month at 10:00.

Needs on the PC: Node.js, the mobile-pwa app folder, and a "Backup Service"
admin account (with a password set) in the app.

====================================================================
A) SAVE BACKUPS TO THE SHARE DRIVE
====================================================================
One-time prep
1. Install Node.js (if `node -v` shows nothing): https://nodejs.org -> LTS
   Windows installer -> Next/Install (may need an admin password). Reopen the
   terminal, run `node -v` to confirm.
2. Put the whole `mobile-pwa` folder on the PC (copy it, or `git clone` the repo).
3. In the app: Administration > Staff -> "Backup Service" exists (Engineer,
   admin rights) with a password set.

Set up
4. Open ...\mobile-pwa\tools\backup in File Explorer. Type `powershell` in the
   address bar, press Enter.
5. Run:
   powershell -ExecutionPolicy Bypass -File .\Install-ShareBackupTask.ps1
   (default location: ...\Handover Tool\Backups; for another folder add
    -Destination "\\server\share\...\YourFolder")
6. Enter the Backup Service name and password. It schedules the task and runs
   the first backup now.
7. Check the share -> Handover Tool -> Backups for the two zips + backup-log.txt.

Runs on the 1st each month at 10:00 (PC on and on the company network).

====================================================================
B) SAVE BACKUPS TO SHAREPOINT / ONEDRIVE
====================================================================
One-time prep
1. Install Node.js - same as A-1.
2. Put the `mobile-pwa` folder on the PC - same as A-2.
3. Sign in to the OneDrive app as opr1211@rashpetco.com. Wait until
   "OneDrive - Rashid Petroleum Company" shows in File Explorer with the
   "Handover Database Backup" folder inside.
4. "Backup Service" account - same as A-3.
5. Right-click the Handover Database Backup folder -> Copy as path.

Set up
6. Open ...\mobile-pwa\tools\backup, type `powershell` in the address bar, Enter.
7. Run (paste your path inside the quotes):
   powershell -ExecutionPolicy Bypass -File .\Install-ShareBackupTask.ps1 -Destination "C:\Users\<you>\OneDrive - Rashid Petroleum Company\Handover Database Backup"
8. Enter the Backup Service name and password. It schedules the task and runs
   the first backup now.
9. Check the OneDrive folder - the two zips appear and OneDrive uploads them;
   the team sees them online.

Runs on the 1st each month at 10:00 (PC on, signed in, OneDrive running).

====================================================================
NOTES (both)
- Remove a scheduled backup from a PC:  (same command) -Remove
- Set it up on only ONE PC per destination, or you get duplicate copies.
- Check / run manually: Task Scheduler > "Plant Handover backup to share".
- If Node can't be installed (locked-down PC), use a PC that already has it.
- Restore: unzip, then
    LOCAL zip  -> local app: Choose folder -> the HandoverData_ folder
    ONLINE zip -> online app: Administration > Shared folder > Import
