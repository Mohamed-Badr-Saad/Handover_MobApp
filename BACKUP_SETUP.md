# Monthly backup to OneDrive – setup (one time, about 20 minutes)

Every 1st of the month GitHub (in the cloud – nothing runs on a PC) signs in to the online
app as an administrator, makes two zips with the app's own export code, and uploads them to
the OneDrive folder **Handover Database Backup**:

| File | Use it to |
|---|---|
| `Plant_Handover_LOCAL_HandoverData_<date>.zip` | open the data in the **local** app: unzip → *Choose folder* → pick the `HandoverData_…` folder |
| `Plant_Handover_ONLINE_backup_<date>.zip` | restore the **online** app: unzip → Administration → Shared folder → Import → choose the folder |

Every backup is kept (nothing is ever deleted from the folder). If a run fails, GitHub e-mails you.

---

## 1. Microsoft app registration (lets GitHub put files in your OneDrive)

portal.azure.com → **Microsoft Entra ID** → **App registrations** → **New registration**
* Name: `Plant Handover Backup` · Accounts: *this organizational directory only* · no redirect URI → **Register**
* Copy **Application (client) ID** and **Directory (tenant) ID**.
* **Authentication** → *Advanced settings* → **Allow public client flows: Yes** → Save.
* **API permissions** → Add a permission → Microsoft Graph → **Delegated** → tick
  `Files.ReadWrite` (and `offline_access`, `User.Read`) → Add.

If you cannot open *App registrations*, or step 4 later says **"Need admin approval"**, ask IT to
create it / press **Grant admin consent** for these three delegated permissions.

## 2. A sign-in for the backup (in the Plant Handover app)

Best: Administration → Staff → **Add person** `Backup Service` (role Engineer, **Administrator
rights** on), then sign in once as Backup Service to set its password. (Your own admin account
also works, but then changing your password breaks the backup until you update the secret.)

## 3. GitHub secrets

a) A token that lets the job save the renewed Microsoft sign-in:
github.com → your picture → **Settings → Developer settings → Fine-grained tokens → Generate new
token** → *Only select repositories*: this repo → *Repository permissions*: **Secrets: Read and
write** → Generate, copy it. (Put a reminder in your calendar before it expires.)

b) Repo → **Settings → Secrets and variables → Actions → New repository secret**, add:

| Name | Value |
|---|---|
| `HANDOVER_BACKUP_NAME` | the backup person's name exactly as on the sign-in list, e.g. `Backup Service` |
| `HANDOVER_BACKUP_PASSWORD` | that person's password |
| `MS_CLIENT_ID` | Application (client) ID from step 1 |
| `MS_TENANT_ID` | Directory (tenant) ID from step 1 |
| `ONEDRIVE_FOLDER` | the sharing link of the *Handover Database Backup* folder |
| `SECRETS_PAT` | the token from 3a |

## 4. Connect OneDrive (once)

Repo → **Actions** → *Connect OneDrive (backup sign-in)* → **Run workflow**. Open the running job,
step *Sign in with a code*: it shows an address and a code. Open
https://microsoft.com/devicelogin on any device, enter the code and sign in as **opr1211** (the
owner of the folder). The job saves the sign-in and finishes green.

## 5. Test

Actions → *Monthly backup to OneDrive* → **Run workflow**. After a few minutes the two zips appear
in the OneDrive folder. From now on it runs by itself on the 1st of every month.

---

**If a run fails**, open it in Actions – the red step says why:
* *sign-in failed … wrong password* → update `HANDOVER_BACKUP_PASSWORD`.
* *Microsoft sign-in expired or was revoked* (e.g. after changing your Microsoft password) → run
  *Connect OneDrive* again.
* *gh: … 403* in the last step → the `SECRETS_PAT` token expired; make a new one (3a).

Privacy: the secrets are stored encrypted by GitHub and never appear in the code or logs. The
Microsoft permission is *delegated*: the job can only do what opr1211's account can do, and it only
writes to the backup folder.
