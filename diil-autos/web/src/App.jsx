import { useEffect, useRef, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useNavigate, useLocation, Link } from 'react-router-dom';
import { get, write, post, me, token, setSession, onSync, queueCount, flush, money, when, vehicleName, download, ROLE_NAME } from './api.js';
import { Chip, Err, Field, useData, QrScanner, EmailConfirm, PasswordInput, QR } from './components/ui.jsx';
import Home from './pages/Home.jsx';
import Stock from './pages/Stock.jsx';
import Security from './pages/Security.jsx';
import Sales, { Sale, PrintSale } from './pages/Sales.jsx';
import CheckIn from './pages/CheckIn.jsx';
import Job from './pages/Job.jsx';
import { Jobs, Vehicles, Vehicle, Customers, Customer } from './pages/Lists.jsx';
import Print from './pages/Print.jsx';
import { DiscountLimit, WhatsAppLink, TagContact, LandingSlides } from './components/OwnerSettings.jsx';
import Files from './pages/Files.jsx';

function SyncBadge() {
  const [s, set] = useState({ queued: 0, online: navigator.onLine });
  useEffect(() => { queueCount().then((q) => set({ queued: q, online: navigator.onLine })); flush(); return onSync(set); }, []);
  if (!s.online) return <span className="sync off" title="Changes are saved on this device and sent when the internet is back">⚡ Offline{s.queued ? ` · ${s.queued} waiting` : ''}</span>;
  return <span className="sync">{s.queued ? `⟳ Sending ${s.queued}…` : '● Online'}</span>;
}

// Each role sees the tabs for its own job.
const NAV = {
  owner: [['/home', 'Dashboard'], ['/check-in', '➕ Check-in'], ['/jobs', 'Jobs'], ['/sales', '🛒 Sales'], ['/stock', 'Store'], ['/vehicles', 'Vehicles'], ['/customers', 'Customers'], ['/scan', '🔍 Scan'], ['/staff', 'Staff'], ['/files', '📁 Files'], ['/backups', 'Backups']],
  receptionist: [['/home', 'Reception'], ['/check-in', '➕ Check-in'], ['/jobs', 'Jobs'], ['/sales', '🛒 Sales'], ['/customers', 'Customers'], ['/vehicles', 'Vehicles'], ['/scan', '🔍 Scan']],
  technician: [['/home', 'My work'], ['/jobs', 'Jobs'], ['/vehicles', 'Vehicles'], ['/stock', 'Parts'], ['/scan', '🔍 Scan']],
  storekeeper: [['/home', 'Store'], ['/stock', 'Stock'], ['/jobs', 'Jobs'], ['/scan', '🔍 Scan']],
  cashier: [['/home', 'Till'], ['/jobs', 'Jobs'], ['/sales', '🛒 Sales'], ['/scan', '🔍 Scan']],
};
export const can = (...roles) => roles.includes(me()?.role);

let audioCtx;
function ding() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.18].forEach((t, i) => { const o = audioCtx.createOscillator(); const g = audioCtx.createGain(); o.frequency.value = i ? 1046 : 784; g.gain.setValueAtTime(0.25, audioCtx.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + t + 0.3); o.connect(g).connect(audioCtx.destination); o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + 0.3); });
    navigator.vibrate?.([120, 60, 120]);
  } catch { /* no sound */ }
}

const b64 = (k) => { const s = atob((k + '='.repeat((4 - (k.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, (c) => c.charCodeAt(0)); };
/** Turn on alerts on this phone / computer: they arrive even when the app is closed or the screen is locked. */
function PhoneAlerts() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState(supported && Notification.permission === 'granted');
  useEffect(() => { if (supported) navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).then((s) => setOn(!!s && Notification.permission === 'granted')).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!supported) return null;
  const enable = async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') return alert('Alerts are blocked. Allow notifications for this site in the browser / phone settings.');
      const reg = await navigator.serviceWorker.ready;
      const { key } = await get('/push/key');
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
      await post('/push/subscribe', { subscription: sub.toJSON() });
      await post('/push/test', {});
      setOn(true);
    } catch (x) { alert(`Could not turn on alerts: ${x.message}`); }
  };
  return on ? null : <button className="btn sm" style={{ background: '#f59e0b', color: '#111' }} onClick={enable} title="Get alerts on this device even when the screen is locked">🔔 Turn on phone alerts</button>;
}

/** Notifications: new jobs, hand-overs, quotes, jobs done… with a sound when one arrives. */
function Bell() {
  const nav = useNavigate(); const [d, setD] = useState({ unread: 0, items: [] }); const [open, setOpen] = useState(false); const last = useRef(null);
  const load = () => get('/notifications').then((x) => {
    if (last.current !== null && x.unread > last.current) ding();
    last.current = x.unread; setD(x);
  }).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, []);
  const openOne = (n) => { setOpen(false); if (!n.read_at) write('POST', '/notifications/read', { ids: [n.id] }).then(load); if (n.job_id) nav(`/jobs/${n.job_id}`); };
  return (<>
    <PhoneAlerts />
    <button className="bell" onClick={() => setOpen(!open)} title="Notifications">🔔{d.unread > 0 && <b>{d.unread}</b>}</button>
    {open && <div className="bell-list">
      <div className="row between" style={{ padding: '8px 12px' }}><b>Notifications</b>{d.unread > 0 && <button className="btn sm ghost" onClick={() => write('POST', '/notifications/read', {}).then(load)}>Mark all read</button>}</div>
      {d.items.length ? d.items.map((n) => <a key={n.id} href="#" className={n.read_at ? '' : 'unread'} onClick={(e) => { e.preventDefault(); openOne(n); }}>{n.text}<div className="small muted">{when(n.created_at)}</div></a>)
        : <p className="muted" style={{ padding: 12 }}>Nothing yet.</p>}
    </div>}
  </>);
}

/** Staff confirm their own email before using the app. */
function EmailGate() {
  const u = me(); const nav = useNavigate();
  const [email, setEmail] = useState(u?.email || ''); const [err, setErr] = useState(null);
  const done = async (emailToken) => {
    try { const user = await post('/me/email', { email_token: emailToken }); setSession(token(), { ...u, ...user, email_required: true }); nav('/home'); window.location.reload(); } catch (x) { setErr(x); }
  };
  return (<div className="center"><div className="card" style={{ maxWidth: 460 }}>
    <img className="brand-big" src="/logo.png" alt="DiiL Autos" />
    <h2>Confirm your email</h2>
    <p className="muted">Hello {u?.name}. Every staff account needs a confirmed email address for job notifications and account recovery. We will send you a 6-digit code.</p>
    <Err e={err} />
    <EmailConfirm email={email} onEmail={setEmail} verified={false} onVerified={done} label="Your email" />
    <button className="btn ghost sm" onClick={() => { setSession(null); nav('/login'); }}>Sign out</button>
  </div></div>);
}

function Shell({ children }) {
  const u = me(); const nav = useNavigate();
  const links = NAV[u?.role] || NAV.receptionist;
  return (<>
    <header className="top">
      <Link to="/home" className="logo"><img src="/logo.png" alt="DiiL Autos" /></Link>
      <nav>{links.map(([to, t]) => <NavLink key={to} to={to} end>{t}</NavLink>)}</nav>
      <div className="who"><SyncBadge /><Bell /><Link to="/security" style={{ color: 'inherit' }} title="Your account security">{u?.twofa_enabled ? '🔒' : '🔓'} {u?.name} · {ROLE_NAME[u?.role] || u?.role}</Link>
        <button className="btn sm ghost" onClick={() => { setSession(null); nav('/login'); }}>Sign out</button></div>
    </header>
    <main>{children}</main>
  </>);
}

function Login() {
  const nav = useNavigate();
  const [setup, setSetup] = useState(null); const [f, setF] = useState({ name: '', phone: '', password: '' }); const [err, setErr] = useState(null);
  const [step2, setStep2] = useState(null); const [code, setCode] = useState('');
  const done = (d) => { setSession(d.token, { ...d.user, email_required: !!d.email_required }); if (d.backup_left !== undefined && d.backup_left < 3) alert(`Only ${d.backup_left} backup code(s) left. Make new ones on the Security page.`); let back = '/home'; try { back = sessionStorage.getItem('after_login') || '/home'; sessionStorage.removeItem('after_login'); } catch { /* storage blocked */ } window.location.replace(back.startsWith('/') ? back : '/home'); }; // a full load so the whole app sees the new session
  const [syncing, setSyncing] = useState(false);
  useEffect(() => { get('/setup').then((d) => { setSetup(!!d.needsSetup); setSyncing(!!d.syncing); }).catch(() => setSetup(false)); }, []);
  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    try {
      if (step2) return done(await post('/auth/2fa', { ticket: step2, code }));
      const d = await write('POST', setup ? '/setup' : '/auth/login', f); if (d.queued) throw new Error('Connect to the internet to sign in');
      if (d.need_2fa) { setStep2(d.ticket); setCode(''); return; }
      done(d);
    } catch (x) { setErr(x); if (step2 && x.status === 401 && /again/.test(x.message)) setStep2(null); }
  };
  if (step2) return (<div className="center"><form className="card" onSubmit={submit}>
    <img className="brand-big" src="/logo.png" alt="DiiL Autos" />
    <p className="muted">Two-step sign-in: type the 6-digit code from your authenticator app, or one of your backup codes.</p>
    <Err e={err} />
    <Field label="Code"><input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" autoFocus required style={{ fontSize: 22, letterSpacing: 4 }} /></Field>
    <button className="btn" style={{ width: '100%' }}>Sign in</button>
    <button type="button" className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setStep2(null)}>← Back</button>
  </form></div>);
  return (<div className="center"><form className="card" onSubmit={submit}>
    <img className="brand-big" src="/logo.png" alt="DiiL Autos" />
    <p className="muted">{setup ? 'First time: create the owner account.' : 'Workshop sign in'}</p>
    {syncing && <div className="warn">This shop server is copying everything from diilautos.com for the first time. Keep the internet on for a minute, then sign in with your usual phone number and password.</div>}
    <Err e={err} />
    {setup && <Field label="Your name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>}
    <Field label="Phone number"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" required /></Field>
    <Field label="Password"><PasswordInput value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} minLength={setup ? 8 : 1} autoComplete={setup ? 'new-password' : 'current-password'} required /></Field>
    <button className="btn" style={{ width: '100%' }}>{setup ? 'Create owner account' : 'Sign in'}</button>
  </form></div>);
}

export function Dashboard() {
  const { data: d, error } = useData(() => get('/dashboard'), []);
  if (error) return <Err e={error} />;
  if (!d) return <p className="muted">Loading…</p>;
  const c = d.counts || {};
  const Row = ({ j, extra }) => <Link className="item" to={`/jobs/${j.id}`}><span><b>{j.number}</b> · {vehicleName(j)} {j.plate && <span className="muted">{j.plate}</span>}</span><span className="muted small">{extra}</span></Link>;
  return (<>
    {d._offline && <div className="warn">Offline: showing the last saved figures.</div>}
    <div className="grid" style={{ marginBottom: 14 }}>
      <Link className="stat" to="/jobs?status=open"><b>{d.in_workshop}</b>In the workshop →</Link>
      <Link className="stat" to="/jobs?status=awaiting_approval"><b>{c.awaiting_approval || 0}</b>Awaiting approval →</Link>
      <Link className="stat" to="/jobs?view=working"><b>{(c.in_progress || 0) + (c.approved || 0) + (c.diagnosing || 0) + (c.quality_check || 0)}</b>Being worked on →</Link>
      <Link className="stat" to="/jobs?status=ready"><b>{c.ready || 0}</b>Ready for pickup →</Link>
      <Link className="stat" to="/jobs?view=today"><b>{d.today.checked_in}</b>Checked in today →</Link>
      {d.today.takings !== undefined && <Link className="stat" to="/jobs?view=paid_today"><b>{money(d.today.takings)}</b>Taken today →</Link>}
      {d.unpaid !== undefined && <Link className="stat" to="/jobs?view=owing"><b>{money(d.unpaid)}</b>Owed by customers →</Link>}
    </div>
    <div className="grid">
      <div className="card list"><h2>✅ Ready for pickup</h2>{d.ready.length ? d.ready.map((j) => <Row key={j.id} j={j} extra={j.customer_phone} />) : <p className="muted">None</p>}</div>
      <div className="card list"><h2>⏰ Past promised time</h2>{d.overdue.length ? d.overdue.map((j) => <Row key={j.id} j={j} extra={when(j.promised_at)} />) : <p className="muted">None</p>}</div>
      <div className="card list"><h2>🅿️ Here over 2 weeks</h2>{d.long_stay.length ? d.long_stay.map((j) => <Row key={j.id} j={j} extra={when(j.created_at)} />) : <p className="muted">None</p>}</div>
    </div>
  </>);
}

/** Signed out: go to sign-in, then come back to a scanned tag's job. */
// A tag's QR opened by someone who is not signed in: show the job it belongs to; staff can sign in for the full job.
function PublicTag() {
  const code = new URLSearchParams(useLocation().search).get('code');
  const [t, setT] = useState(null); const [err, setErr] = useState(null);
  useEffect(() => {
    if (!code) return;
    fetch(`/api/public/tag/${encodeURIComponent(code)}`).then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Could not look up this tag'); setT(d); })
      .catch((e) => setErr(e.message || 'Could not look up this tag. Check the internet.'));
  }, [code]);
  if (!code) return <ToLogin />;
  const signIn = () => { try { sessionStorage.setItem('after_login', `/scan?code=${encodeURIComponent(code)}`); } catch { /* storage blocked */ } window.location.assign('/login'); };
  return (
    <div style={{ minHeight: '100vh', background: '#f1f5f9', padding: 16 }}>
      <div className="card" style={{ maxWidth: 480, margin: '24px auto' }}>
        <h2 style={{ marginTop: 0, color: '#0b4fd6' }}>DiiL Autos</h2>
        {err && <p style={{ color: '#b91c1c' }}>{err}</p>}
        {!t && !err && <p>Looking up tag {code}…</p>}
        {t && <>
          <p style={{ fontSize: 22, fontWeight: 800, margin: '4px 0' }}>🏷 {t.tag}</p>
          <p style={{ margin: '4px 0' }}>Job <b>{t.number}</b></p>
          {t.customer && <p style={{ margin: '4px 0' }}>Customer: <b>{t.customer}</b></p>}
          {t.customer_phone && <p style={{ margin: '4px 0' }}>Customer phone: <a href={`tel:${t.customer_phone.replace(/[^\d+]/g, '')}`}>{t.customer_phone}</a></p>}
          {t.vehicle && <p style={{ margin: '4px 0' }}>{t.vehicle}{t.plate ? ` · ${t.plate}` : ''}</p>}
          {t.label && <p style={{ margin: '10px 0', padding: 10, borderRadius: 10, background: '#e0ecff', fontWeight: 700 }}>{t.label}</p>}
          {t.payment && <p style={{ margin: '10px 0', padding: 10, borderRadius: 10, fontWeight: 700, background: t.payment === 'Paid in full' ? '#dcfce7' : t.payment === 'Part paid' ? '#fef3c7' : '#fee2e2' }}>💳 {t.payment}</p>}
          {t.status !== 'released' && t.status !== 'cancelled' && <p className="muted">This item belongs to a vehicle at DiiL Autos. If you found it, please return it or call us.</p>}
          {t.phone && <p style={{ margin: '4px 0' }}>📞 <a href={`tel:${t.phone.replace(/[^\d+]/g, '')}`}>{t.phone}</a></p>}
          {t.address && <p style={{ margin: '4px 0' }}>📍 {t.address}</p>}
          <p className="muted" style={{ fontSize: 13 }}>Tag {code}</p>
        </>}
        <button className="btn" style={{ width: '100%', marginTop: 12 }} onClick={signIn}>Staff: sign in to open the job</button>
      </div>
    </div>
  );
}

function ToLogin() {
  const loc = useLocation();
  if (loc.pathname === '/scan' && loc.search) { try { sessionStorage.setItem('after_login', `/scan${loc.search}`); } catch { /* storage blocked */ } }
  return <Navigate to="/login" />;
}

// Scan a QR tag: the camera opens straight away (any phone or laptop); or type / USB-scan the code.
function Scan() {
  const nav = useNavigate(); const [code, setCode] = useState(''); const [err, setErr] = useState(null); const [cam, setCam] = useState(true); const [n, setN] = useState(0);
  const linked = new URLSearchParams(useLocation().search).get('code'); // a tag's QR opened with the phone camera
  useEffect(() => { if (linked) go(linked); }, [linked]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async (c) => {
    setErr(null);
    const v = String(c || '').trim(); const m = v.match(/(DA-W?\d{6}(?:-[0-9A-F]{6})?)/i); // the QR may hold a link or the bare code
    try { const t = await get(`/tags/${encodeURIComponent((m ? m[1] : v).toUpperCase())}`); nav(`/jobs/${t.job_id}`); } catch (x) { setErr(x); setN((k) => k + 1); }
  };
  return (<div className="card" style={{ maxWidth: 560 }}>
    <h1>Scan a tag</h1>
    <p className="muted">Point the camera at the QR on a key, brainbox or part, or type the job number (e.g. DA-000012).</p>
    <Err e={err} />
    {cam ? <QrScanner key={n} onCode={go} /> : null}
    <button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setCam(!cam)}>{cam ? 'Stop camera' : '📷 Scan with camera'}</button>
    <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); go(code); }}>
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Tag code or job number" style={{ flex: 1 }} /><button className="btn">Open</button>
    </form>
  </div>);
}

/** Owner: require two-step sign-in for every account. */
function TwoFaPolicy() {
  const { data, reload } = useData(() => get('/me/2fa'), []);
  if (!data) return null;
  const set = async (on) => { try { await write('PUT', '/settings/require-2fa', { on }); reload(); } catch (x) { alert(x.message); } };
  return (<div className="card"><div className="row between"><div><h2 style={{ margin: 0 }}>🔒 Two-step sign-in for all staff</h2>
    <p className="small muted" style={{ margin: '4px 0 0' }}>{data.required ? 'Required: every account must use an authenticator app code at sign-in.' : 'Optional: each person can turn it on from the 🔓 next to their name.'}</p></div>
    <button className={`btn ${data.required ? 'ghost' : ''}`} onClick={() => set(!data.required)}>{data.required ? 'Make optional' : 'Require for everyone'}</button></div></div>);
}

function Staff() {
  const { data, error, reload } = useData(() => get('/users'), []);
  const [f, setF] = useState({ name: '', phone: '', role: 'receptionist', password: '' }); const [err, setErr] = useState(null);
  const add = async (e) => { e.preventDefault(); setErr(null); try { await write('POST', '/users', f); setF({ name: '', phone: '', role: 'receptionist', password: '' }); reload(); } catch (x) { setErr(x); } };
  const change = async (u, body) => { try { await write('PATCH', `/users/${u.id}`, body); reload(); return true; } catch (x) { alert(x.message); return false; } };
  const [ed, setEd] = useState(null);
  const remove = async (u) => { if (!confirm(`Delete ${u.name}? They will no longer be able to sign in. Their past work stays in the history.`)) return; try { await write('DELETE', `/users/${u.id}`); reload(); } catch (x) { alert(x.message); } };
  return (<>
    <TwoFaPolicy />
    <DiscountLimit />
    <TagContact />
    <LandingSlides />
    <WhatsAppLink />
    <form className="card" onSubmit={add}><h1>Staff</h1><Err e={err || error} />
      <div className="grid">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Phone (used to sign in)"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></Field>
        <Field label="Role"><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{['receptionist', 'storekeeper', 'technician', 'cashier', 'owner'].map((r) => <option key={r} value={r}>{ROLE_NAME[r]}</option>)}</select></Field>
        <Field label="Password (8+ characters)"><input value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} minLength={8} required /></Field>
      </div><button className="btn">Add staff</button>
    </form>
    <div className="card scroll"><table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>2-step</th><th>Role</th><th>Status</th><th /></tr></thead><tbody>
      {(data || []).map((u) => (ed?.id === u.id ? <tr key={u.id}>
        <td><input value={ed.name} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></td>
        <td><input value={ed.phone} onChange={(e) => setEd({ ...ed, phone: e.target.value })} inputMode="tel" /></td>
        <td><input type="email" value={ed.email || ''} onChange={(e) => setEd({ ...ed, email: e.target.value })} placeholder="they confirm it at next sign-in" /></td>
        <td colSpan={2} className="row"><button className="btn sm" onClick={async () => { if (await change(u, { name: ed.name, phone: ed.phone, email: ed.email })) setEd(null); }}>Save</button>
          <button className="btn sm ghost" onClick={() => setEd(null)}>Cancel</button></td></tr>
        : <tr key={u.id}><td>{u.name}</td><td>{u.phone}</td><td className="small">{u.email ? <>{u.email} {u.email_verified ? '✔' : ''}</> : <span className="muted">not confirmed yet</span>}</td>
        <td>{u.totp_enabled ? '🔒 on' : <span className="muted">off</span>}</td>
        <td><select value={u.role} onChange={(e) => change(u, { role: e.target.value })} style={{ width: 'auto' }}>{Object.entries(ROLE_NAME).map(([r, t]) => <option key={r} value={r}>{t}</option>)}</select></td><td>{u.active ? 'Active' : 'Disabled'}</td>
        <td className="row"><button className="btn sm ghost" onClick={() => change(u, { active: !u.active })}>{u.active ? 'Disable' : 'Enable'}</button>
          <button className="btn sm ghost" onClick={() => { const p = prompt(`New password for ${u.name} (8+ characters)`); if (p) change(u, { password: p }); }}>Reset password</button>
          {!!u.totp_enabled && u.id !== me()?.id && <button className="btn sm ghost" onClick={() => confirm(`Reset two-step sign-in for ${u.name}? Use this if they lost their phone; they set it up again at next sign-in.`) && change(u, { reset_2fa: true })}>Reset 2-step</button>}
          <button className="btn sm ghost" onClick={() => setEd({ id: u.id, name: u.name, phone: u.phone, email: u.email })}>✏️ Edit</button>
          {u.id !== me()?.id && <button className="btn sm ghost" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} onClick={() => remove(u)}>🗑 Delete</button>}</td></tr>))}
    </tbody></table></div>
    <p className="small muted">Roles: <b>Receptionist</b> checks cars in, confirms customer emails, shares job cards, sends customers to the cashier · <b>Store manager</b> signs for cars / devices and parts, keeps the store list (parts and labour, with prices), receives stock with the supplier invoice · <b>Technician</b> diagnoses, repairs, programs brainboxes and keys, saves device data (only they and the owner open ECU files and key PINs) · <b>Cashier</b> takes payment and hands over · <b>Owner</b> everything. Quote lines are picked from the store list only; prices come from it (owner and store manager set them; only the owner changes a price on a job). Each person confirms their own email the first time they sign in.</p>
  </>);
}

/** Owner: how this server runs (online / shop server), its shop-network address with a QR code, and sync. */
function ShopNetwork() {
  const { data: s, reload } = useData(() => get('/shop-status'), []);
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const now = async () => { setBusy(true); try { await post('/shop-status/sync-now', {}); } catch { /* shown below */ } setBusy(false); reload(); };
  return (<div className="card"><h1>📡 Shop network</h1>
    {s.role === 'shop' ? <>
      <p>This computer is the <b>shop server</b>: phones and computers on the shop Wi-Fi work through it even when the internet is down, and it keeps diilautos.com up to date whenever the internet is on.</p>
      <h3>Connect phones and computers</h3>
      <p className="small muted">On the shop Wi-Fi, open this address (or scan it), or type it in the DiiL app's “Shop server” choice. The first time, the browser warns about the certificate: choose <b>Advanced → Proceed</b>. It is this shop computer's own certificate.</p>
      <div className="row" style={{ gap: 18, alignItems: 'flex-start' }}>{s.lan.map((u) => <div key={u} style={{ textAlign: 'center' }}><QR text={`${u}/home`} size={150} /><div><code style={{ fontSize: 15 }}>{u}</code></div></div>)}
        {!s.lan.length && <p className="warn">This computer is not on a network.</p>}</div>
      <h3>Sync with diilautos.com</h3>
      <p>{s.last_error ? <span style={{ color: 'var(--red)' }}>⚠ Not synced: {s.last_error}. It keeps trying; work carries on here meanwhile.</span> : <>✔ Last synced <b>{when(s.last_ok)}</b>.</>}
        {' '}{s.pending ? `${s.pending} change(s) waiting to go up.` : 'Nothing waiting.'}</p>
      <button className="btn" disabled={busy} onClick={now}>{busy ? 'Syncing…' : '⟳ Sync now'}</button>
      {s.errors?.length > 0 && <details style={{ marginTop: 8 }}><summary className="small muted">Records that could not be applied</summary>{s.errors.map((e) => <div key={e.id} className="small">{when(e.at)} · {e.tbl} {e.pk}: {e.error}</div>)}</details>}
    </> : s.role === 'cloud' ? <p>This is the <b>online server</b>, and a shop server syncs with it. Jobs created online are numbered <b>DA-W…</b>, so they never clash with the shop's own numbers.</p>
      : <p className="muted">To let the shop work with no internet, install the DiiL Autos Windows app on the shop computer and choose <b>Shop server</b>. It needs the sync key: set <code>SYNC_KEY</code> (a long random text) in this server's <code>.env</code> and give it to whoever sets up the shop computer.</p>}
  </div>);
}

function Backups() {
  const { data, error, reload } = useData(() => get('/backups'), []);
  const audit = useData(() => get('/audit'), []);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(null);
  const run = async () => { setBusy(true); try { const r = await write('POST', '/backups'); setMsg(`Backup ${r.name} done (${r.files_copied} new files copied).`); reload(); } catch (x) { setMsg(x.message); } finally { setBusy(false); } };
  return (<>
    <ShopNetwork />
    <div className="card"><h1>Backups</h1>
      <p className="muted">The server makes a backup every day by itself: the whole database plus every photo and ECU/key file, kept for 30 days in <code>{data?.dir}</code>. Download one now and then to keep a copy off the server.</p>
      {msg && <div className="ok">{msg}</div>}<Err e={error} />
      <p>Last backup: <b>{when(data?.last)}</b></p>
      <button className="btn" disabled={busy} onClick={run}>{busy ? 'Backing up…' : 'Back up now'}</button>
      <div className="scroll" style={{ marginTop: 12 }}><table><tbody>{(data?.backups || []).map((b) => <tr key={b.name}><td>{b.name}</td><td>{(b.size / 1024).toFixed(0)} KB database</td>
        <td><button className="btn sm ghost" onClick={() => download(`/backups/${b.name}/download`, `diil-autos-backup-${b.name}.tar.gz`).catch((x) => alert(x.message))}>⬇ Download (with all files)</button></td></tr>)}</tbody></table></div>
    </div>
    <div className="card scroll"><h2>Activity log</h2><p className="small muted">Sign-ins, payments, releases, and every time someone opened an ECU file or a key PIN.</p>
      <table><tbody>{(audit.data || []).slice(0, 200).map((a) => <tr key={a.id}><td className="small">{when(a.created_at)}</td><td>{a.user_name || '—'}</td><td>{a.action}</td><td className="small muted">{a.detail}</td></tr>)}</tbody></table></div>
  </>);
}

export default function App() {
  const u = me(); const authed = !!u;
  useEffect(() => {
    if (!authed) return;
    get('/me').then((x) => {
      const was = me(); setSession(token(), { ...was, ...x });
      const gateOf = (v) => `${!!(v?.email_required && !v?.email_verified)}${!!(v?.twofa_required && !v?.twofa_enabled)}`;
      if (gateOf(x) !== gateOf(was)) window.location.reload(); // email / two-step settings changed since sign-in
    }).catch(() => {});
  }, [authed]);
  if (authed && u.email_required && !u.email_verified) return <Routes><Route path="/login" element={<Login />} /><Route path="*" element={<EmailGate />} /></Routes>;
  if (authed && u.twofa_required && !u.twofa_enabled) return <Routes><Route path="/login" element={<Login />} /><Route path="*" element={<Security gate />} /></Routes>;
  return (<Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/print/:id/:what" element={authed ? <Print /> : <Navigate to="/login" />} />
    {!authed && <Route path="/scan" element={<PublicTag />} />}
    <Route path="/print-sale/:id/:what" element={authed ? <PrintSale /> : <Navigate to="/login" />} />
    <Route path="*" element={authed ? <Shell><Routes>
      <Route path="/home" element={<Home />} />
      <Route path="/" element={<Navigate to="/home" replace />} />
      <Route path="/check-in" element={can('owner', 'receptionist') ? <CheckIn /> : <Navigate to="/home" />} />
      <Route path="/stock" element={<Stock />} />
      <Route path="/security" element={<Security />} />
      <Route path="/sales" element={can('owner', 'receptionist', 'cashier') ? <Sales /> : <Navigate to="/home" />} />
      <Route path="/sales/:id" element={<Sale />} />
      <Route path="/jobs" element={<Jobs />} />
      <Route path="/jobs/:id" element={<Job />} />
      <Route path="/vehicles" element={<Vehicles />} />
      <Route path="/vehicles/:id" element={<Vehicle />} />
      <Route path="/customers" element={<Customers />} />
      <Route path="/customers/:id" element={<Customer />} />
      <Route path="/scan" element={<Scan />} />
      <Route path="/staff" element={can('owner') ? <Staff /> : <Navigate to="/home" />} />
      <Route path="/files" element={can('owner') ? <Files /> : <Navigate to="/home" />} />
      <Route path="/backups" element={can('owner') ? <Backups /> : <Navigate to="/home" />} />
      <Route path="*" element={<Navigate to="/home" />} />
    </Routes></Shell> : <ToLogin />} />
  </Routes>);
}

export { Chip };
