// Owner extras: the photo slides on the public landing page, and the owner's own
// file cabinet (folders of files kept on this server, plus a link to a Google Drive folder).
// Files live under data/files, so the daily backup copies them too.
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { db, uuid, audit, FILES_DIR } = require('./db');
const { S, wrap } = require('./lib');
const { allow } = require('./auth');

const r = express.Router();
const SLIDES_DIR = path.join(FILES_DIR, '_slides');
const OWNER_DIR = path.join(FILES_DIR, '_owner');
const fail = (status, msg) => Object.assign(new Error(msg), { status });
const put = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const setting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';

// ---- Landing page slides ----------------------------------------------------
const MAX_SLIDES = 12;
const slides = () => { try { const v = JSON.parse(setting('landing_slides') || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const saveSlides = (list) => put('landing_slides', JSON.stringify(list));
const publicSlides = () => slides().filter((s) => fs.existsSync(path.join(SLIDES_DIR, s.file))).map((s) => ({ src: `/slides/${s.file}`, caption: s.caption || '' }));
const IMG = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const slideUpload = multer({ dest: path.join(FILES_DIR, '.incoming'), limits: { fileSize: 15 * 1024 * 1024 } });

r.get('/slides', allow('owner'), (req, res) => res.json(slides().map((s) => ({ ...s, src: `/slides/${s.file}` }))));
r.post('/slides', allow('owner'), slideUpload.single('file'), wrap((req, res) => {
  const f = req.file;
  try {
    if (!f || !IMG[f.mimetype]) throw fail(400, 'Choose a photo (JPG, PNG, WebP or GIF)');
    const list = slides();
    if (list.length >= MAX_SLIDES) throw fail(400, `Up to ${MAX_SLIDES} photos. Remove one first.`);
    const id = uuid(); const file = `${id}${IMG[f.mimetype]}`;
    fs.mkdirSync(SLIDES_DIR, { recursive: true });
    fs.renameSync(f.path, path.join(SLIDES_DIR, file));
    list.push({ id, file, caption: S(req.body?.caption, 140) || '' });
    saveSlides(list); audit(req.user.id, 'landing.slide_added', 'settings', null);
    res.status(201).json(list.map((s) => ({ ...s, src: `/slides/${s.file}` })));
  } finally { if (f && fs.existsSync(f.path)) fs.unlinkSync(f.path); }
}));
// Reorder and re-caption: { order: [id…], captions: { id: text } }
r.put('/slides', allow('owner'), wrap((req, res) => {
  const list = slides(); const order = Array.isArray(req.body?.order) ? req.body.order : list.map((s) => s.id);
  const caps = req.body?.captions || {};
  const next = [...order.map((id) => list.find((s) => s.id === id)).filter(Boolean), ...list.filter((s) => !order.includes(s.id))]
    .map((s) => (s.id in caps ? { ...s, caption: S(caps[s.id], 140) || '' } : s));
  saveSlides(next);
  res.json(next.map((s) => ({ ...s, src: `/slides/${s.file}` })));
}));
r.delete('/slides/:id', allow('owner'), wrap((req, res) => {
  const list = slides(); const s = list.find((x) => x.id === req.params.id);
  if (!s) throw fail(404, 'Photo not found');
  fs.rmSync(path.join(SLIDES_DIR, path.basename(s.file)), { force: true });
  saveSlides(list.filter((x) => x.id !== s.id)); audit(req.user.id, 'landing.slide_removed', 'settings', null);
  res.json(slides().map((x) => ({ ...x, src: `/slides/${x.file}` })));
}));

// ---- Owner files --------------------------------------------------------------
// One level of folders. Names are cleaned so nothing can reach outside the cabinet.
const clean = (name, max = 100) => String(name || '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, max).trim();
const folderPath = (name) => { const n = clean(name, 60); if (!n) throw fail(400, 'Folder name is needed'); return { name: n, dir: path.join(OWNER_DIR, n) }; };
const fileUpload = multer({ dest: path.join(FILES_DIR, '.incoming'), limits: { fileSize: 200 * 1024 * 1024 } });
const DRIVE = /^https:\/\/(drive|docs)\.google\.com\/[^\s<>"']+$/;

r.get('/owner-files', allow('owner'), (req, res) => {
  fs.mkdirSync(path.join(OWNER_DIR, 'General'), { recursive: true });
  const folders = fs.readdirSync(OWNER_DIR, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => ({
    name: e.name,
    files: fs.readdirSync(path.join(OWNER_DIR, e.name), { withFileTypes: true }).filter((f) => f.isFile() && !f.name.startsWith('.'))
      .map((f) => { const st = fs.statSync(path.join(OWNER_DIR, e.name, f.name)); return { name: f.name, size: st.size, modified: st.mtime.toISOString() }; })
      .sort((a, b) => b.modified.localeCompare(a.modified)),
  })).sort((a, b) => (a.name === 'General' ? -1 : b.name === 'General' ? 1 : a.name.localeCompare(b.name)));
  res.json({ folders, drive_url: setting('drive_url') });
});
r.post('/owner-files/folders', allow('owner'), wrap((req, res) => {
  const { name, dir } = folderPath(req.body?.name);
  fs.mkdirSync(dir, { recursive: true }); audit(req.user.id, 'owner_files.folder_added', 'settings', null, name);
  res.status(201).json({ name });
}));
r.delete('/owner-files/folders/:folder', allow('owner'), wrap((req, res) => {
  const { name, dir } = folderPath(req.params.folder);
  if (!fs.existsSync(dir)) throw fail(404, 'Folder not found');
  if (fs.readdirSync(dir).some((n) => !n.startsWith('.'))) throw fail(400, 'Empty the folder first');
  fs.rmSync(dir, { recursive: true, force: true }); audit(req.user.id, 'owner_files.folder_removed', 'settings', null, name);
  res.json({ ok: true });
}));
r.post('/owner-files', allow('owner'), fileUpload.single('file'), wrap((req, res) => {
  const f = req.file;
  try {
    if (!f) throw fail(400, 'Choose a file');
    const { name: folder, dir } = folderPath(req.body?.folder || 'General');
    fs.mkdirSync(dir, { recursive: true });
    const base = clean(f.originalname) || 'file'; const ext = path.extname(base); const stem = base.slice(0, base.length - ext.length) || 'file';
    let name = base; for (let i = 2; fs.existsSync(path.join(dir, name)); i += 1) name = `${stem} (${i})${ext}`;
    fs.renameSync(f.path, path.join(dir, name));
    audit(req.user.id, 'owner_files.uploaded', 'settings', null, `${folder}/${name}`);
    res.status(201).json({ folder, name });
  } finally { if (f && fs.existsSync(f.path)) fs.unlinkSync(f.path); }
}));
const fileAt = (req) => {
  const { dir } = folderPath(req.params.folder); const name = clean(req.params.name);
  const p = path.join(dir, name);
  if (!name || path.dirname(p) !== dir || !fs.existsSync(p)) throw fail(404, 'File not found');
  return { p, name };
};
r.get('/owner-files/:folder/:name', allow('owner'), wrap((req, res) => { const { p, name } = fileAt(req); res.download(p, name); }));
r.delete('/owner-files/:folder/:name', allow('owner'), wrap((req, res) => {
  const { p, name } = fileAt(req); fs.rmSync(p); audit(req.user.id, 'owner_files.removed', 'settings', null, `${req.params.folder}/${name}`);
  res.json({ ok: true });
}));
r.put('/settings/drive', allow('owner'), wrap((req, res) => {
  const url = String(req.body?.url || '').trim();
  if (url && !DRIVE.test(url)) throw fail(400, 'Paste a Google Drive link (it starts with https://drive.google.com/)');
  put('drive_url', url.slice(0, 500)); audit(req.user.id, 'settings.drive_url', 'settings', null);
  res.json({ drive_url: url });
}));

module.exports = { router: r, publicSlides, SLIDES_DIR };
