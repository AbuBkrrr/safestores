# Moving DiiL Autos to cPanel hosting

DiiL Autos runs on cPanel as a **Node.js app**, using the "Setup Node.js App" icon. No Docker is needed.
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

1. **Domains:** add `diilautos.com.ng` to the cPanel account, as the main domain or as an Addon Domain.
2. **Setup Node.js App → Create Application** with these settings:
   - Node.js version: **22** (or 20)
   - Application mode: **Production**
   - Application root: `diilautos`. This is a folder in your home directory, **not** inside public_html.
   - Application URL: `diilautos.com.ng`
   - Application startup file: `src/index.js`

   Then press **Create**.
3. **File Manager:**
   1. Open the `diilautos` folder.
   2. Upload `DiiL-Autos-cPanel.zip` and **Extract** it there. You should then see `package.json`, `src` and `public`.
   3. Upload `diil-move-<date>.tar.gz` and **Extract** it in the same folder. This adds `data/` and `.env`. To see `.env`, turn on "Show hidden files" in File Manager settings.
4. **Setup Node.js App:** press **Run NPM Install**, then **Restart**.
5. Open `https://diilautos.com.ng/health`. It should show `{"ok":true}`. Until DNS moves, try it through the host's temporary URL or preview link.

## 3. Switch the domain over

1. Right before the switch, run the export on the VPS again, so the newest jobs come along.
2. Stop the old app so nobody keeps working on it:

   ```bash
   cd /opt/safestores/diil-autos && docker compose stop
   ```

3. Upload the new tar.gz, extract it over the old copy (it only replaces `data/` and `.env`), then **Restart** the app.
4. At your domain registrar, point `diilautos.com.ng` and `www` at the cPanel host, either with its nameservers or with an A record to its IP.
5. In cPanel → **SSL/TLS Status**, run AutoSSL for the domain once DNS has moved.

If anything goes wrong, start the VPS copy again with `docker compose start` and point DNS back.

## Updating later

1. Download the new `DiiL-Autos-cPanel.zip`.
2. Extract it into `diilautos` and let it overwrite. Your `data/` and `.env` are not touched.
3. **Run NPM Install**, then **Restart**.

## Good to know

- **Settings** are in `diilautos/.env`: email, workshop phone, sync key and so on. Edit it in File Manager, then Restart the app.
  - Never lose `DIIL_SECRET_KEY`. Without it, the stored key PINs can't be read.
- **Backups** go to `diilautos/data/backups` every day. cPanel's own account backups also cover that folder. Download a copy now and then.
- **Sleeping:** cPanel may stop the app when nobody is using it and start it again on the next visit. That first visit takes a few seconds.
- **Invoice photo reading** uses the built-in reader, because shared hosting has no system Tesseract. It works, but more slowly.
- **The shop computer** (the Windows app with SYNC_KEY) keeps syncing with no change, because it goes by the domain name.
- **If Run NPM Install fails on `better-sqlite3`:** ask the host to allow downloads from github.com during install, or to run `npm install` in the app folder for you.
