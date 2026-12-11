const fs = require('fs');
const path = require('path');
// Hosting without Docker (cPanel): settings can live in a .env file next to package.json.
// Values already set by the host win.
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
const app = require('./app');
const { schedule } = require('./backup');
const { startSyncLoop } = require('./sync');

const port = Number(process.env.PORT) || 4100;
app.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`DiiL Autos running on port ${port}`));
// Shop server: also HTTPS on the shop network (phones need it for the camera), with its own certificate.
if (process.env.LAN_HTTPS_PORT) {
  const { DATA_DIR } = require('./db');
  const certFile = path.join(DATA_DIR, 'lan-cert.json');
  let pems = fs.existsSync(certFile) ? JSON.parse(fs.readFileSync(certFile, 'utf8')) : null;
  if (!pems) {
    pems = require('selfsigned').generate([{ name: 'commonName', value: 'DiiL Autos shop' }], { days: 3650, keySize: 2048, algorithm: 'sha256' });
    fs.writeFileSync(certFile, JSON.stringify(pems));
  }
  require('https').createServer({ key: pems.private, cert: pems.cert }, app).listen(Number(process.env.LAN_HTTPS_PORT), '0.0.0.0',
    () => console.log(`Shop network: https on port ${process.env.LAN_HTTPS_PORT}`));
}
schedule();
startSyncLoop();
