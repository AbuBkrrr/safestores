# Moving DiiL Autos to cPanel / DirectAdmin hosting

DiiL Autos runs on shared hosting (cPanel or DirectAdmin, e.g. Go54) as a **Node.js app**, using "Setup Node.js App" (DirectAdmin: Extra Features → Setup Node.js App). No Docker is needed.
SAFE Stores stays on the VPS. Only DiiL Autos moves.

**The host must offer:**
- "Setup Node.js App" with **Node 20 or 22**
- File Manager (SSH/Terminal is useful too)
- At least **1 GB RAM** for the app

Ask the host what upload limit they set. The app takes ECU/key files of up to 200 MB, but many shared hosts stop uploads at 64–128 MB.

## 1. Get the files

- **The app:** download `DiiL-Autos-cPanel.zip` from
  https://github.com/AbuBkrrr/safestores/releases/tag/diil-autos-apps
  It is rebuilt automatically whenever DiiL Autos changes.
- **Your data from the VPS** (database, photos, ECU/key files, secret key). On the VPS, run:

  ```bash
  cd /opt/safestores && git pull && bash diil-autos/cpanel/export-from-vps.sh
  ```

  This makes `/root/diil-move-<date>.tar.gz`. Download it with WinSCP or FileZilla over SFTP, and keep it private.

## 2. Create the app in cPanel

1. **Domains:** `diilautos.com` must be on the hosting account (on Go54 it is the account's main domain).
2. **Setup Node.js App → Create Application** with these settings:
   - Node.js version: **22** (or 20)
   - Application mode: **Production**
   - Application root: `diilautos`. This is a folder in your home directory, **not** inside public_html.
   - Application URL: `diilautos.com` (leave the path empty)
   - Application startup file: `src/index.js`

   Then press **Create**.
3. **File Manager:**
   1. Open the `diilautos` folder.
   2. Upload `DiiL-Autos-cPanel.zip` and **Extract** it there. You should then see `package.json`, `src` and `public`.
   3. Upload `diil-move-<date>.tar.gz` and **Extract** it in the same folder. This adds `data/` and `.env`. To see `.env`, turn on "Show hidden files" in File Manager settings.
4. **Setup Node.js App:** press **Run NPM Install**, then **Restart**.
5. Open `https://diilautos.com/health`. It should show `{"ok":true}`. Until DNS moves, try it through the host's temporary URL or preview link.

## 3. Switch the domain over

1. Right before the switch, run the export on the VPS again, so the newest jobs come along.
2. Stop the old app so nobody keeps working on it:

   ```bash
   cd /opt/safestores/diil-autos && docker compose stop
   ```

3. Upload the new tar.gz, extract it over the old copy (it only replaces `data/` and `.env`), then **Restart** the app.
4. At your domain registrar, point `diilautos.com` and `www` at the cPanel host, either with its nameservers or with an A record to its IP.
5. Turn on free SSL (Let's Encrypt) for the domain: cPanel → **SSL/TLS Status** → AutoSSL, or DirectAdmin → **SSL Certificates** → free certificate.

If anything goes wrong, start the VPS copy again with `docker compose start` and point DNS back.

## The new address: diilautos.com

The app now uses **diilautos.com** (diilautos.com.ng is dropped). The export script changes `PUBLIC_URL` and `MAIL_FROM` in `.env` for you. After the move:

- **Phones:** install the new Android app from https://diilautos.com/download/android. The old app still points at .com.ng.
- **Windows / shop server:** install the new `DiiL-Autos-Windows.exe`, or open Settings (Ctrl+Shift+S) and set Online server to `https://diilautos.com`.
- **Everyone signs in again** once on the new address, and turns phone alerts on again.
- **Email:** if you send through Resend, verify `diilautos.com` in Resend first. Otherwise use the hosting's own mailbox: set `SMTP_HOST=mail.diilautos.com`, `SMTP_PORT=587`, and `SMTP_USER` / `SMTP_PASS` from an email account made in the panel.
- **WhatsApp:** in the Meta app, change the webhook URL to the `diilautos.com` address shown on the Staff page.
- **Customer quote links** that were already sent with .com.ng will stop working. Send the quote again.

## Updating later (automatic)

Every change merged on GitHub goes live by itself within about 15 minutes. The host checks for a new version every 5 minutes, installs it, restarts the app and checks `/health`. If the new version doesn't start, it puts the old one back. `data/` and `.env` are never touched.

**Turn it on once.** Run this in the hosting terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/AbuBkrrr/safestores/main/diil-autos/cpanel/auto-update.sh -o ~/domains/diilautos.com/diilautos/auto-update.sh && bash ~/domains/diilautos.com/diilautos/auto-update.sh --install
```

- It should end with "Updated to …" or "Already up to date".
- If it says it could not set cron, add the line it prints under **Cron Jobs** in the panel.
- The log is in `~/.diil-update/update.log`.

**By hand**, if ever needed: extract a new `DiiL-Autos-cPanel.zip` into `diilautos`, press **Run NPM Install**, then **Restart**.

## Good to know

- **Settings** are in `diilautos/.env`: email, workshop phone, sync key and so on. Edit it in File Manager, then Restart the app.
  - Never lose `DIIL_SECRET_KEY`. Without it, the stored key PINs can't be read.
- **Backups** go to `diilautos/data/backups` every day. cPanel's own account backups also cover that folder. Download a copy now and then.
- **Sleeping:** cPanel may stop the app when nobody is using it and start it again on the next visit. That first visit takes a few seconds.
- **Invoice photo reading** uses the built-in reader, because shared hosting has no system Tesseract. It works, but more slowly.
- **The shop computer** (the Windows app with SYNC_KEY) keeps syncing with no change, because it goes by the domain name.
- **If Run NPM Install fails on `better-sqlite3`:** ask the host to allow downloads from github.com during install, or to run `npm install` in the app folder for you.
