// DiiL Autos for Windows: opens the workshop app (diilautos.com.ng) in its own
// window with a desktop shortcut. Camera, notifications and the offline mode of
// the web app work as in the browser.
const { app, BrowserWindow, shell, session } = require('electron');

const SITE = process.env.DIIL_URL || 'https://diilautos.com.ng';
const ORIGIN = new URL(SITE).origin;

if (!app.requestSingleInstanceLock()) app.quit();
let win;
function open() {
  win = new BrowserWindow({ width: 1280, height: 820, minWidth: 380, title: 'DiiL Autos', autoHideMenuBar: true, backgroundColor: '#f4f7fc',
    webPreferences: { contextIsolation: true, sandbox: true } });
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} DiiLAutosApp`);
  win.loadURL(`${SITE}/home`);
  // Links to WhatsApp, phone, email and other sites open in the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (new URL(url).origin !== ORIGIN) { shell.openExternal(url); return { action: 'deny' }; } return { action: 'allow' }; });
  win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== ORIGIN) { e.preventDefault(); shell.openExternal(url); } });
}
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  // Camera (photos, QR tags), microphone-free; notifications; only for the DiiL site.
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(new URL(details.requestingUrl || wc.getURL()).origin === ORIGIN && ['media', 'notifications', 'clipboard-sanitized-write'].includes(perm)));
  open();
});
app.on('window-all-closed', () => app.quit());
