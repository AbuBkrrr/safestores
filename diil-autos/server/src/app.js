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
app.use(express.json({ limit: '2mb' }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth/2fa', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }));
app.use('/api/setup', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false }));
app.get('/health', (req, res) => res.json({ ok: true }));
app.use('/api/public', rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false }), require('./public'));
app.use('/api', require('./api'));

// The web app (built into ../public); every other path loads it.
const web = process.env.WEB_DIR || path.join(__dirname, '..', 'public');
if (fs.existsSync(web)) {
  // The public landing page; signed-in staff are sent on to the app by the page itself.
  app.get('/', (req, res) => res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(web, 'welcome.html')));
  app.use(express.static(web, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (/sw\.js$|index\.html$|welcome\.html$/.test(p)) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get(/^(?!\/api\/).*/, (req, res) => res.setHeader('Cache-Control', 'no-cache').sendFile(path.join(web, 'index.html')));
}

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server' : err.message });
});
module.exports = app;
