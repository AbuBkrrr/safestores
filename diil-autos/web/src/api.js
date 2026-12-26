// Talking to the server, with offline support:
// - every screen's data is kept in this device's storage, so it still opens offline;
// - changes made offline (check-ins, notes, payments, photos, ECU files…) wait in
//   a queue here and are sent, in order, as soon as the internet is back.
const DB_NAME = 'diil-autos';
let dbp;
function idb() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('cache'); req.result.createObjectStore('queue', { keyPath: 'n', autoIncrement: true }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function store(name, mode, fn) {
  const d = await idb();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(name, mode); const s = tx.objectStore(name);
    const req = fn(s);
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const cacheGet = (k) => store('cache', 'readonly', (s) => s.get(k)).catch(() => undefined);
const cachePut = (k, v) => store('cache', 'readwrite', (s) => s.put(v, k)).catch(() => {});

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => ((Math.random() * 16) | 0).toString(16)));
export const token = () => localStorage.getItem('diil_token');
export const me = () => { try { return JSON.parse(localStorage.getItem('diil_user')); } catch { return null; } };
export function setSession(t, u) {
  if (t) { localStorage.setItem('diil_token', t); localStorage.setItem('diil_user', JSON.stringify(u)); } else { localStorage.removeItem('diil_token'); localStorage.removeItem('diil_user'); }
}

const listeners = new Set();
export const onSync = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = async () => { const n = await queueCount(); listeners.forEach((fn) => fn({ queued: n, online: navigator.onLine })); };
export const queueCount = () => store('queue', 'readonly', (s) => s.count()).catch(() => 0);

class ApiError extends Error { constructor(msg, status, data) { super(msg); this.status = status; this.data = data; } }

async function send(method, url, body, isForm) {
  const headers = token() ? { Authorization: `Bearer ${token()}` } : {};
  if (body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${url}`, { method, headers, body: body === undefined ? undefined : isForm ? body : JSON.stringify(body) });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && !url.startsWith('/auth') && !url.startsWith('/setup')) { setSession(null); window.location.href = '/login'; }
  // Email was switched on after this person signed in: take them to the "confirm your email" screen.
  if (res.status === 403 && data?.code === 'TWOFA_SETUP' && !(me()?.twofa_required && !me()?.twofa_enabled)) { setSession(token(), { ...me(), twofa_required: true, twofa_enabled: false }); window.location.href = '/home'; }
  if (res.status === 403 && data?.code === 'EMAIL_UNVERIFIED' && !(me()?.email_required && me()?.email_verified === false)) { setSession(token(), { ...me(), email_required: true, email_verified: false }); window.location.href = '/home'; }
  if (!res.ok) throw new ApiError(data?.error || `Error ${res.status}`, res.status, data);
  return data;
}

/** Read: the server's answer, or this device's last copy when offline. */
export async function get(url) {
  try {
    const data = await send('GET', url);
    cachePut(url, data);
    return data;
  } catch (e) {
    if (e.status) throw e;
    const cached = await cacheGet(url);
    if (cached !== undefined) return Object.assign(Array.isArray(cached) ? [...cached] : { ...cached }, { _offline: true });
    throw new ApiError('No internet, and this page was not opened before on this device', 0);
  }
}

/** Write: sent now, or queued when offline (returned as { queued: true }). */
export async function write(method, url, body) {
  try { return await send(method, url, body); } catch (e) {
    if (e.status) throw e;
    await store('queue', 'readwrite', (s) => s.add({ method, url, body, at: Date.now() }));
    notify();
    return { ...(body || {}), queued: true };
  }
}

/** Sent now or refused: for things that need the internet (email codes…). */
export const post = (url, body) => send('POST', url, body).catch((e) => { throw e.status ? e : new ApiError('This needs the internet. Try again when you are online.', 0); });

/** Any method, sent now or refused (no offline queue). */
export const sendNow = (method, url, body) => send(method, url, body).catch((e) => { throw e.status ? e : new ApiError('This needs the internet. Try again when you are online.', 0); });

export const postForm = (url, fd) => send('POST', url, fd, true).catch((e) => { throw e.status ? e : new ApiError('This needs the internet. Try again when you are online.', 0); });

/** Upload a file (photo, ECU dump, supplier invoice…); queued with the file itself when offline. */
export async function upload(fields, file, url = '/files') {
  const form = () => {
    const fd = new FormData();
    Object.entries(fields).forEach(([k, v]) => v != null && fd.append(k, v));
    if (file) fd.append('file', file, file.name || 'photo.jpg');
    return fd;
  };
  try { return await send('POST', url, form(), true); } catch (e) {
    if (e.status) throw e;
    await store('queue', 'readwrite', (s) => s.add({ method: 'UPLOAD', url, fields, file, name: file?.name, at: Date.now() }));
    notify();
    return { ...fields, queued: true };
  }
}

let flushing = false;
/** Send everything waiting in the queue, oldest first. */
export async function flush() {
  if (flushing || !navigator.onLine || !token()) return;
  flushing = true;
  try {
    for (;;) {
      const items = await store('queue', 'readonly', (s) => s.getAll(null, 1));
      const it = items?.[0];
      if (!it) break;
      try {
        if (it.method === 'UPLOAD') {
          const fd = new FormData();
          Object.entries(it.fields).forEach(([k, v]) => v != null && fd.append(k, v));
          if (it.file) fd.append('file', it.file, it.name || 'file');
          await send('POST', it.url || '/files', fd, true);
        } else await send(it.method, it.url, it.body);
      } catch (e) {
        if (!e.status) break; // still offline: try again later
        // The server refused it (e.g. a mistake in the data): keep a note and move on.
        const failed = JSON.parse(localStorage.getItem('diil_failed') || '[]');
        failed.push({ what: `${it.method} ${it.url}`, error: e.message, at: new Date().toISOString() });
        localStorage.setItem('diil_failed', JSON.stringify(failed.slice(-50)));
      }
      await store('queue', 'readwrite', (s) => s.delete(it.n));
      notify();
    }
  } finally { flushing = false; notify(); }
}
window.addEventListener('online', () => { flush(); notify(); });
window.addEventListener('offline', notify);
setInterval(flush, 20000);

/** Open a protected file (photo / ECU dump) with the sign-in token. */
export async function openFile(id, name, inline) {
  const res = await fetch(`/api/files/${id}${inline ? '?inline=1' : ''}`, { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'Could not open the file'); }
  const url = URL.createObjectURL(await res.blob());
  if (inline) return url;
  const a = document.createElement('a'); a.href = url; a.download = name || 'file'; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  return null;
}
/** Open a protected file (e.g. a supplier invoice) in a new tab. */
export async function openUrl(url) {
  const w = window.open('', '_blank');
  const res = await fetch(`/api${url}`, { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) { w?.close(); throw new Error('Could not open the file'); }
  const href = URL.createObjectURL(await res.blob());
  if (w) w.location.href = href; else window.location.href = href;
}
export async function download(url, name) {
  const res = await fetch(`/api${url}`, { headers: { Authorization: `Bearer ${token()}` } });
  if (!res.ok) throw new Error('Download failed');
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a'); a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
}

export const money = (n) => `₦${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
export const when = (d) => (d ? new Date(d).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const STATUS = {
  received: ['Received', '#64748b'], diagnosing: ['Diagnosing', '#7c3aed'], awaiting_approval: ['Awaiting approval', '#d97706'],
  approved: ['Approved', '#0891b2'], in_progress: ['In progress', '#0b4fd6'], quality_check: ['Quality check', '#9333ea'],
  ready: ['Ready for pickup', '#16a34a'], released: ['Released', '#334155'], cancelled: ['Cancelled', '#b91c1c'],
};
export const ROLE_NAME = { owner: 'Owner', receptionist: 'Receptionist', technician: 'Technician', cashier: 'Cashier', storekeeper: 'Store manager' };
export const PLACE_NAME = { reception: 'Reception', store: 'Store', workshop: 'Workshop', customer: 'With the customer' };
export const vehicleName = (v) => (v?.kind === 'device' ? [v.device_type || 'Device', v.serial_number].filter(Boolean).join(' · ')
  : [v?.make, v?.model, v?.year].filter(Boolean).join(' ') || 'Vehicle');
