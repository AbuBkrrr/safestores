const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');

const app = express();
app.set('trust proxy', Number(process.env.TRUST_PROXY) || 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(compression());
// Shop ⇄ cloud sync (its own body limits, so before the normal JSON parser).
app.use('/api/sync', rateLimit({ windowMs: 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false }), require('./sync').router);
// WhatsApp Business webhook (Meta signs the raw body, so before the JSON parser).
app.use('/api/whatsapp', rateLimit({ windowMs: 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false }), require('./whatsapp').router);
app.use(express.json({ limit: '2mb' }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth/2fa', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }));
app.use('/api/setup', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false }));
app.get('/health', (req, res) => res.json({ ok: true }));
// App downloads: the newest Android app and Windows installer, built by GitHub Actions ("DiiL Autos apps").
const DOWNLOADS = { android: 'DiiL-Autos-Android.apk', windows: 'DiiL-Autos-Windows.exe' };
app.get('/download/:what', (req, res) => {
  const f = DOWNLOADS[req.params.what];
  if (!f) return res.status(404).send('Not found');
  res.redirect(302, `${process.env.DOWNLOAD_BASE || 'https://github.com/AbuBkrrr/safestores/releases/download/diil-autos-apps'}/${f}`);
});
app.use('/api/public', rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }), require('./public'));
app.use('/api', require('./api'));
// Landing page slide photos (public).
app.use('/slides', express.static(require('./extras').SLIDES_DIR, { maxAge: '1d', fallthrough: false }));

// The web app (built into ../public); every other path loads it.
const web = process.env.WEB_DIR || path.join(__dirname, '..', 'public');
if (fs.existsSync(web)) {
  // The public landing page; signed-in staff are sent on to the app by the page itself.
  app.get('/', (req, res) => res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(web, 'welcome.html')));
  app.get('/approve/:id', (req, res) => res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(web, 'approve.html')));
  app.use(express.static(web, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (/sw\.js$|index\.html$|welcome\.html$/.test(p)) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get(/^(?!\/api\/).*/, (req, res) => res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
}

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
});
module.exports = app;
