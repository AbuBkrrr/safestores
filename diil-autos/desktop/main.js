// DiiL Autos for Windows. Three ways to run:
//  • Online: opens diilautos.com in its own window.
//  • Shop server: this computer runs DiiL for the whole shop over the Wi-Fi /
//    network, with no internet needed, and syncs with diilautos.com whenever
//    the internet is up. Keep this computer on and the app open (it sits in the tray).
//  • Join the shop server: another computer in the shop uses the shop server.
const { app, BrowserWindow, shell, session, ipcMain, Tray, Menu, nativeImage, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

const CLOUD = process.env.DIIL_URL || 'https://diilautos.com';
const cfgFile = () => path.join(app.getPath('userData'), 'diil.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return null; } };
const saveCfg = (c) => fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2));
const isPrivate = (host) => /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);

if (!app.requestSingleInstanceLock()) app.quit();
let win; let tray; let quitting = false; let cfg = null; let siteOrigin = new URL(CLOUD).origin;

function startShopServer(c) {
  const dataDir = path.join(app.getPath('userData'), 'shop-data');
  Object.assign(process.env, {
    NODE_ENV: 'production', DATA_DIR: dataDir, PORT: '4100', HOST: '0.0.0.0', LAN_HTTPS_PORT: '4443',
    WEB_DIR: path.join(__dirname, 'server', 'public'), BACKUP_DIR: path.join(dataDir, 'backups'),
    DIIL_SECRET_KEY: c.secret, SYNC_UPSTREAM: c.upstream || CLOUD, SYNC_KEY: c.syncKey, PUBLIC_URL: c.upstream || CLOUD,
    ...(c.resendKey ? { RESEND_API_KEY: c.resendKey, MAIL_FROM: c.mailFrom || 'DiiL Autos <no-reply@diilautos.com>' } : {}),
  });
  require('./server/src/index.js');
}

function open(url) {
  if (!win) {
    win = new BrowserWindow({ width: 1280, height: 820, minWidth: 380, title: 'DiiL Autos', autoHideMenuBar: true, backgroundColor: '#f4f7fc', icon: path.join(__dirname, 'build', 'icon.png'),
      webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.js') } });
    win.webContents.setUserAgent(`${win.webContents.getUserAgent()} DiiLAutosApp`);
    win.webContents.setWindowOpenHandler(({ url: u }) => { if (!u || u === 'about:blank') return { action: 'allow' }; // label print preview
      if (!u.startsWith('file:') && new URL(u).origin !== siteOrigin) { shell.openExternal(u); return { action: 'deny' }; } return { action: 'allow' }; });
    win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('file:') && new URL(u).origin !== siteOrigin) { e.preventDefault(); shell.openExternal(u); } });
    win.on('close', (e) => { if (cfg?.mode === 'shop' && !quitting) { e.preventDefault(); win.hide(); } }); // the shop server keeps running in the tray
  }
  win.loadURL(url);
}

function launch() {
  cfg = readCfg();
  // diilautos.com.ng was dropped for diilautos.com: move saved settings over.
  if (cfg && /diilautos\.com\.ng/i.test(JSON.stringify(cfg))) { cfg = JSON.parse(JSON.stringify(cfg).replace(/diilautos\.com\.ng/gi, 'diilautos.com')); saveCfg(cfg); }
  if (!cfg) return open(`file://${path.join(__dirname, 'setup.html')}`);
  if (cfg.mode === 'shop') {
    startShopServer(cfg);
    siteOrigin = 'http://localhost:4100';
    setTimeout(() => open('http://localhost:4100/home'), 1500);
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 }));
    tray.setToolTip('DiiL Autos shop server: running');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open DiiL Autos', click: () => { win.show(); win.focus(); } },
      { label: 'Settings…', click: () => open(`file://${path.join(__dirname, 'setup.html')}`) },
      { type: 'separator' },
      { label: 'Stop the shop server and quit', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('double-click', () => { win.show(); win.focus(); });
  } else if (cfg.mode === 'join') {
    siteOrigin = new URL(cfg.shopUrl).origin;
    open(`${siteOrigin}/home`);
  } else {
    siteOrigin = new URL(CLOUD).origin;
    open(`${CLOUD}/home`);
  }
}

// Set-up screen: check the cloud details, save, restart.
ipcMain.handle('diil:get', () => ({ cfg: readCfg(), cloud: CLOUD }));
ipcMain.handle('diil:check-cloud', async (e, { upstream, syncKey }) => {
  const res = await fetch(`${(upstream || CLOUD).replace(/\/$/, '')}/api/sync/hello`, { headers: { Authorization: `Bearer ${syncKey}` }, signal: AbortSignal.timeout(15000) });
  if (res.status === 401) throw new Error('The sync key is wrong.');
  if (!res.ok) throw new Error(`The online server answered ${res.status}. Is sync set up there?`);
  const d = await res.json();
  if (!d.secret) throw new Error('The online server did not share its key.');
  return { secret: d.secret };
});
ipcMain.handle('diil:check-shop', async (e, { shopUrl }) => {
  const res = await fetch(`${shopUrl.replace(/\/$/, '')}/health`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('No DiiL shop server at that address.');
  return { ok: true };
});
ipcMain.handle('diil:save', (e, c) => {
  const prev = readCfg();
  saveCfg(c);
  if (prev?.mode === 'shop' && c.mode !== 'shop') dialog.showMessageBoxSync({ message: 'The shop server on this computer will stop. Other devices will need the new server address.' });
  app.relaunch(); quitting = true; app.exit(0);
});

// Shop network: the shop server's own certificate is trusted for addresses inside the shop.
app.on('certificate-error', (e, wc, url, err, cert, cb) => { const h = new URL(url).hostname; if (isPrivate(h)) { e.preventDefault(); cb(true); } else cb(false); });
app.on('second-instance', () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const u = details.requestingUrl || wc.getURL();
    cb(!u.startsWith('file:') && new URL(u).origin === siteOrigin && ['media', 'notifications', 'clipboard-sanitized-write'].includes(perm));
  });
  // Bluetooth label printers: a paired printer is a Bluetooth COM port (Web Serial). Only the shop's own pages may use it.
  const ours = (o) => { try { return new URL(o).origin === siteOrigin; } catch { return false; } };
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => (perm === 'serial' ? ours(origin) : true));
  session.defaultSession.setDevicePermissionHandler((d) => d.deviceType === 'serial' && ours(d.origin));
  session.defaultSession.on('select-serial-port', (e, ports, wc, cb) => {
    e.preventDefault();
    const bt = ports.filter((p) => /bluetooth|bthenum/i.test(`${p.displayName || ''} ${p.portName || ''}`));
    cb((bt[0] || ports[0])?.portId || '');
  });
  // Ctrl+Shift+S opens the set-up screen in every mode.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'DiiL Autos', submenu: [
    { label: 'Settings…', accelerator: 'CmdOrCtrl+Shift+S', click: () => open(`file://${path.join(__dirname, 'setup.html')}`) },
    { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ] }]));
  launch();
});
app.on('window-all-closed', () => { if (cfg?.mode !== 'shop') app.quit(); });
