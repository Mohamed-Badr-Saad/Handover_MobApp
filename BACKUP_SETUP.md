# Monthly backup (to GitHub) - setup, about 5 minutes

Every 1st of the month GitHub (in the cloud - nothing runs on a PC) signs in to the online
app as an administrator, makes two zips with the app's own export code, and saves them as a
**Release** in this private repo. Open the repo's **Releases** tab (or Code -> Releases) to
download any month:

| File | Use it to |
|---|---|
| `Plant_Handover_LOCAL_HandoverData_<date>.zip` | open the data in the **local** app: unzip -> Choose folder -> pick the `HandoverData_...` folder |
| `Plant_Handover_ONLINE_backup_<date>.zip` | restore the **online** app: unzip -> Administration -> Shared folder -> Import -> choose the folder |

Every backup is kept. If a run fails, GitHub e-mails you.

## 1. A backup sign-in (in the Plant Handover app)

Administration -> Staff -> **Add person** `Backup Service`, role Engineer, **Administrator
rights** on. Sign in once as Backup Service to set its password. (Then you can hide it:
Edit -> **Hidden service account**.)

## 2. Two GitHub secrets

Repo -> **Settings -> Secrets and variables -> Actions -> New repository secret**:

| Name | Value |
|---|---|
| `HANDOVER_BACKUP_NAME` | the backup person's name exactly as typed, e.g. `Backup Service` |
| `HANDOVER_BACKUP_PASSWORD` | that person's password |

That is all - the job uses GitHub's own built-in token to save the Release, so there is
nothing else to connect. No Microsoft, no Azure, no personal access token.

## 3. Test

Repo -> **Actions -> Monthly backup -> Run workflow**. After a few minutes a new entry
appears under **Releases** with the two zips. From then on it runs by itself on the 1st of
every month.

---

**If a run fails**, open it in Actions - the red step says why:
* *sign-in failed ... wrong password* -> update `HANDOVER_BACKUP_PASSWORD`.
* The export step is the only one that can fail normally; the Release step uses GitHub's own token.

Privacy: the backup holds staff names and plant records. It is stored only in this private
repo, visible to the same people who can see the code. Keep the repo private.
