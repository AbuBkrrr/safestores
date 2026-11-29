import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useNavigate, Link } from 'react-router-dom';
import { get, write, me, setSession, onSync, queueCount, flush, money, when, vehicleName, download } from './api.js';
import { Chip, Err, Field, useData } from './components/ui.jsx';
import CheckIn from './pages/CheckIn.jsx';
import Job from './pages/Job.jsx';
import { Jobs, Vehicles, Vehicle, Customers, Customer } from './pages/Lists.jsx';
import Print from './pages/Print.jsx';

function SyncBadge() {
  const [s, set] = useState({ queued: 0, online: navigator.onLine });
  useEffect(() => { queueCount().then((q) => set({ queued: q, online: navigator.onLine })); flush(); return onSync(set); }, []);
  if (!s.online) return <span className="sync off" title="Changes are saved on this device and sent when the internet is back">⚡ Offline{s.queued ? ` · ${s.queued} waiting` : ''}</span>;
  return <span className="sync">{s.queued ? `⟳ Sending ${s.queued}…` : '● Online'}</span>;
}

function Shell({ children }) {
  const u = me(); const nav = useNavigate();
  const links = [['/', 'Dashboard'], ['/check-in', '➕ Check-in'], ['/jobs', 'Jobs'], ['/vehicles', 'Vehicles'], ['/customers', 'Customers'], ['/scan', '🔍 Scan tag'],
    ...(u?.role === 'owner' ? [['/staff', 'Staff'], ['/backups', 'Backups']] : [])];
  return (<>
    <header className="top">
      <Link to="/" className="logo">DiiL <b>Autos</b></Link>
      <nav>{links.map(([to, t]) => <NavLink key={to} to={to} end={to === '/'}>{t}</NavLink>)}</nav>
      <div className="who"><SyncBadge /><span>{u?.name} · {u?.role}</span>
        <button className="btn sm ghost" onClick={() => { setSession(null); nav('/login'); }}>Sign out</button></div>
    </header>
    <main>{children}</main>
  </>);
}

function Login() {
  const nav = useNavigate();
  const [setup, setSetup] = useState(null); const [f, setF] = useState({ name: '', phone: '', password: '' }); const [err, setErr] = useState(null);
  useEffect(() => { get('/setup').then((d) => setSetup(!!d.needsSetup)).catch(() => setSetup(false)); }, []);
  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    try { const d = await write('POST', setup ? '/setup' : '/auth/login', f); if (d.queued) throw new Error('Connect to the internet to sign in'); setSession(d.token, d.user); nav('/'); } catch (x) { setErr(x); }
  };
  return (<div className="center"><form className="card" onSubmit={submit}>
    <p className="brand-big">DiiL Autos</p>
    <p className="muted">{setup ? 'First time: create the owner account.' : 'Workshop sign in'}</p>
    <Err e={err} />
    {setup && <Field label="Your name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>}
    <Field label="Phone number"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} inputMode="tel" required /></Field>
    <Field label="Password"><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} minLength={setup ? 8 : 1} required /></Field>
    <button className="btn" style={{ width: '100%' }}>{setup ? 'Create owner account' : 'Sign in'}</button>
  </form></div>);
}

function Dashboard() {
  const { data: d, error } = useData(() => get('/dashboard'), []);
  if (error) return <Err e={error} />;
  if (!d) return <p className="muted">Loading…</p>;
  const c = d.counts || {};
  const Row = ({ j, extra }) => <Link className="item" to={`/jobs/${j.id}`}><span><b>{j.number}</b> · {vehicleName(j)} {j.plate && <span className="muted">{j.plate}</span>}</span><span className="muted small">{extra}</span></Link>;
  return (<>
    {d._offline && <div className="warn">Offline: showing the last saved figures.</div>}
    <div className="grid" style={{ marginBottom: 14 }}>
      <div className="stat"><b>{d.in_workshop}</b>In the workshop</div>
      <div className="stat"><b>{c.awaiting_approval || 0}</b>Awaiting approval</div>
      <div className="stat"><b>{(c.in_progress || 0) + (c.approved || 0) + (c.diagnosing || 0)}</b>Being worked on</div>
      <div className="stat"><b>{c.ready || 0}</b>Ready for pickup</div>
      <div className="stat"><b>{d.today.checked_in}</b>Checked in today</div>
      {d.today.takings !== undefined && <div className="stat"><b>{money(d.today.takings)}</b>Taken today</div>}
      {d.unpaid !== undefined && <div className="stat"><b>{money(d.unpaid)}</b>Owed by customers</div>}
    </div>
    <div className="grid">
      <div className="card list"><h2>✅ Ready for pickup</h2>{d.ready.length ? d.ready.map((j) => <Row key={j.id} j={j} extra={j.customer_phone} />) : <p className="muted">None</p>}</div>
      <div className="card list"><h2>⏰ Past promised time</h2>{d.overdue.length ? d.overdue.map((j) => <Row key={j.id} j={j} extra={when(j.promised_at)} />) : <p className="muted">None</p>}</div>
      <div className="card list"><h2>🅿️ Here over 2 weeks</h2>{d.long_stay.length ? d.long_stay.map((j) => <Row key={j.id} j={j} extra={when(j.created_at)} />) : <p className="muted">None</p>}</div>
    </div>
  </>);
}

// Scan a QR tag with the camera (where the phone supports it) or type / USB-scan the code.
function Scan() {
  const nav = useNavigate(); const [code, setCode] = useState(''); const [err, setErr] = useState(null); const [cam, setCam] = useState(false);
  const go = async (c) => { setErr(null); try { const t = await get(`/tags/${encodeURIComponent(c.trim())}`); nav(`/jobs/${t.job_id}`); } catch (x) { setErr(x); } };
  useEffect(() => {
    if (!cam) return undefined;
    let stream; let stop = false; const video = document.getElementById('scanv');
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = stream; await video.play();
        const det = new window.BarcodeDetector({ formats: ['qr_code', 'code_128'] });
        while (!stop) { const found = await det.detect(video).catch(() => []); if (found[0]) { stop = true; go(found[0].rawValue); break; } await new Promise((r) => setTimeout(r, 300)); }
      } catch { setErr(new Error('Camera scanning is not available on this device: type the code instead.')); setCam(false); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, [cam]); // eslint-disable-line react-hooks/exhaustive-deps
  return (<div className="card" style={{ maxWidth: 520 }}>
    <h1>Scan a tag</h1>
    <p className="muted">Scan the QR on a key, brainbox or part, or type the job number (e.g. DA-000012).</p>
    <Err e={err} />
    {'BarcodeDetector' in window && <button className="btn" onClick={() => setCam(!cam)}>{cam ? 'Stop camera' : '📷 Scan with camera'}</button>}
    {cam && <video id="scanv" playsInline muted style={{ width: '100%', marginTop: 10, borderRadius: 10 }} />}
    <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); go(code); }}>
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Tag code or job number" autoFocus style={{ flex: 1 }} /><button className="btn">Open</button>
    </form>
  </div>);
}

function Staff() {
  const { data, error, reload } = useData(() => get('/users'), []);
  const [f, setF] = useState({ name: '', phone: '', role: 'receptionist', password: '' }); const [err, setErr] = useState(null);
  const add = async (e) => { e.preventDefault(); setErr(null); try { await write('POST', '/users', f); setF({ name: '', phone: '', role: 'receptionist', password: '' }); reload(); } catch (x) { setErr(x); } };
  const change = async (u, body) => { try { await write('PATCH', `/users/${u.id}`, body); reload(); } catch (x) { alert(x.message); } };
  return (<>
    <form className="card" onSubmit={add}><h1>Staff</h1><Err e={err || error} />
      <div className="grid">
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
        <Field label="Phone (used to sign in)"><input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required /></Field>
        <Field label="Role"><select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{['receptionist', 'technician', 'cashier', 'owner'].map((r) => <option key={r}>{r}</option>)}</select></Field>
        <Field label="Password (8+ characters)"><input value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} minLength={8} required /></Field>
      </div><button className="btn">Add staff</button>
    </form>
    <div className="card scroll"><table><thead><tr><th>Name</th><th>Phone</th><th>Role</th><th>Status</th><th /></tr></thead><tbody>
      {(data || []).map((u) => <tr key={u.id}><td>{u.name}</td><td>{u.phone}</td><td>{u.role}</td><td>{u.active ? 'Active' : 'Disabled'}</td>
        <td className="row"><button className="btn sm ghost" onClick={() => change(u, { active: !u.active })}>{u.active ? 'Disable' : 'Enable'}</button>
          <button className="btn sm ghost" onClick={() => { const p = prompt(`New password for ${u.name} (8+ characters)`); if (p) change(u, { password: p }); }}>Reset password</button></td></tr>)}
    </tbody></table></div>
    <p className="small muted">Roles: <b>receptionist</b> checks cars in and out · <b>technician</b> diagnoses, programs brainboxes and keys (only they and the owner can open ECU files and key PINs) · <b>cashier</b> takes payments · <b>owner</b> everything, staff and backups.</p>
  </>);
}

function Backups() {
  const { data, error, reload } = useData(() => get('/backups'), []);
  const audit = useData(() => get('/audit'), []);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(null);
  const run = async () => { setBusy(true); try { const r = await write('POST', '/backups'); setMsg(`Backup ${r.name} done (${r.files_copied} new files copied).`); reload(); } catch (x) { setMsg(x.message); } finally { setBusy(false); } };
  return (<>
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
  const authed = !!me();
  return (<Routes>
    <Route path="/login" element={<Login />} />
    <Route path="/print/:id/:what" element={authed ? <Print /> : <Navigate to="/login" />} />
    <Route path="*" element={authed ? <Shell><Routes>
      <Route path="/" element={<Dashboard />} />
      <Route path="/check-in" element={<CheckIn />} />
      <Route path="/jobs" element={<Jobs />} />
      <Route path="/jobs/:id" element={<Job />} />
      <Route path="/vehicles" element={<Vehicles />} />
      <Route path="/vehicles/:id" element={<Vehicle />} />
      <Route path="/customers" element={<Customers />} />
      <Route path="/customers/:id" element={<Customer />} />
      <Route path="/scan" element={<Scan />} />
      <Route path="/staff" element={<Staff />} />
      <Route path="/backups" element={<Backups />} />
      <Route path="*" element={<Navigate to="/" />} />
    </Routes></Shell> : <Navigate to="/login" />} />
  </Routes>);
}

export { Chip };
