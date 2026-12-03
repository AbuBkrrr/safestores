import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { get, write, download, me, when, money, vehicleName, openFile, STATUS } from '../api.js';
import { Chip, Err, Photo, useData, EmailConfirm } from '../components/ui.jsx';

function SearchBox({ q, setQ, placeholder }) {
  return <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} style={{ marginBottom: 12 }} />;
}

export function Jobs() {
  const [sp, setSp] = useSearchParams();
  const VIEWS = { working: 'Being worked on', today: 'Checked in today', owing: 'Owed by customers', paid_today: 'Paid today' };
  const view = VIEWS[sp.get('view')] ? sp.get('view') : '';
  const status = view ? '' : (sp.has('status') ? sp.get('status') : 'open');
  const setStatus = (k) => setSp({ status: k });
  const [q, setQ] = useState('');
  const { data, error } = useData(() => get(`/jobs?status=${status}&view=${view}&q=${encodeURIComponent(q)}`), [status, view, q]);
  const sum = (k) => (data || []).reduce((a, j) => a + (Number(j[k]) || 0), 0);
  return (<div className="card"><div className="row between"><h1>Jobs</h1><Link className="btn" to="/check-in">➕ Check in</Link></div>
    <div className="tabs">{[['open', 'In the workshop'], ...Object.entries(STATUS).map(([k, [t]]) => [k, t]), ['', 'All']].map(([k, t]) => <button key={k} className={!view && status === k ? 'on' : ''} onClick={() => setStatus(k)}>{t}</button>)}
      {Object.entries(VIEWS).map(([k, t]) => <button key={k} className={view === k ? 'on' : ''} onClick={() => setSp({ view: k })}>{t}</button>)}</div>
    {view === 'owing' && data && <div className="warn">Total owed: <b>{money(sum('balance'))}</b> on {data.length} job(s). Open a job to send the customer a reminder or take payment.</div>}
    {view === 'paid_today' && data && <div className="ok">Taken today: <b>{money(sum('paid_today'))}</b> on {data.length} job(s).</div>}
    <SearchBox q={q} setQ={setQ} placeholder="Search job number, plate, VIN, customer…" />
    <Err e={error} />{data?._offline && <div className="warn">Offline: last saved list.</div>}
    <div className="list">{(data || []).map((j) => <Link key={j.id} className="item" to={`/jobs/${j.id}`}>
      <span><b>{j.number}</b> · {vehicleName(j)} {j.plate && <span className="muted">{j.plate}</span>}<div className="small muted">{[j.customer_name, j.complaint?.slice(0, 80)].filter(Boolean).join(' · ')}</div></span>
      <span style={{ textAlign: 'right' }}><Chip status={j.status} /><div className="small muted">{j.bay || ''} {j.technician_name && `· ${j.technician_name}`}</div>
        {view === 'owing' && <div className="small" style={{ color: 'var(--red)', fontWeight: 700 }}>owes {money(j.balance)}</div>}
        {view === 'paid_today' && <div className="small" style={{ color: 'var(--green)', fontWeight: 700 }}>paid {money(j.paid_today)}</div>}</span></Link>)}
      {data && !data.length && <p className="muted">No jobs.</p>}</div></div>);
}

export function Vehicles() {
  const [q, setQ] = useState('');
  const { data, error } = useData(() => get(`/vehicles?q=${encodeURIComponent(q)}`), [q]);
  return (<div className="card"><h1>Vehicles & devices</h1><SearchBox q={q} setQ={setQ} placeholder="Plate, VIN, make, serial, owner's phone…" /><Err e={error} />
    <div className="list">{(data || []).map((v) => <Link key={v.id} className="item" to={`/vehicles/${v.id}`}><span>{v.kind === 'device' ? '🔌' : '🚗'} <b>{vehicleName(v)}</b> {v.plate}<div className="small muted">{v.vin && `VIN ${v.vin}`}</div></span><span className="muted small">{v.customer_name}<br />{v.customer_phone}</span></Link>)}</div></div>);
}

export function Vehicle() {
  const { id } = useParams(); const tech = ['owner', 'technician'].includes(me().role);
  const { data: v, error } = useData(() => get(`/vehicles/${id}`), [id]);
  if (error) return <Err e={error} />;
  if (!v) return <p className="muted">Loading…</p>;
  const file = (fid) => v.files.find((f) => f.id === fid);
  const open = (f) => openFile(f.id, f.original_name).catch((x) => alert(x.message));
  return (<>
    <div className="card"><h1>{v.kind === 'device' ? '🔌' : '🚗'} {vehicleName(v)}</h1>
      <p>{[v.plate, v.vin && `VIN ${v.vin}`, v.color, v.engine, v.serial_number && `S/N ${v.serial_number}`].filter(Boolean).join(' · ')}</p>
      {v.customer_name && <p>Owner: <Link to={`/customers/${v.customer_id}`}>{v.customer_name}</Link> · {v.customer_phone}</p>}</div>
    <div className="card list"><h2>Repair history</h2>{v.jobs.map((j) => <Link key={j.id} className="item" to={`/jobs/${j.id}`}><span><b>{j.number}</b> · {j.complaint?.slice(0, 90)}</span><span><Chip status={j.status} /> <span className="small muted">{when(j.created_at)}</span></span></Link>)}</div>
    <div className="card"><h2>🧠 Brainbox records</h2>{v.ecu.length ? v.ecu.map((e) => <div key={e.id} style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
      <b>{e.operation}</b> · {[e.ecu_type, e.part_number, e.sw_version && `SW ${e.sw_version}`, e.tool].filter(Boolean).join(' · ')} <span className="small muted">({e.job_number}, {when(e.created_at)})</span>
      <div className="small">{[['Original', e.original_file_id], ['Written', e.modified_file_id]].filter(([, x]) => x).map(([t, x]) => { const f = file(x); return f && <span key={x} style={{ marginRight: 10 }}>{t}: {tech ? <a href="#" onClick={(ev) => { ev.preventDefault(); open(f); }}>{f.original_name}</a> : f.original_name} <span className="muted">{f.sha256.slice(0, 12)}…</span></span>; })}</div></div>) : <p className="muted small">None</p>}</div>
    <div className="card"><h2>🔑 Key records</h2>{v.keys.length ? v.keys.map((k) => <div key={k.id} className="small" style={{ padding: '4px 0' }}><b>{k.keys_made} × {k.key_type || 'key'}</b> {k.transponder} {k.tool} {k.keys_total != null && `· ${k.keys_total} total`} {k.has_secret && '· 🔒 PIN stored'} <span className="muted">({k.job_number}, {when(k.created_at)})</span></div>) : <p className="muted small">None</p>}</div>
    <div className="card"><h2>📁 All files</h2><div className="photos">{v.files.filter((f) => f.kind === 'photo').map((p) => <Photo key={p.id} id={p.id} />)}</div>
      <table><tbody>{v.files.filter((f) => f.kind !== 'photo').map((f) => <tr key={f.id}><td>{f.kind.replace('_', ' ')}</td><td>{tech || !['ecu_original', 'ecu_modified', 'key_data', 'device_file'].includes(f.kind) ? <a href="#" onClick={(e) => { e.preventDefault(); open(f); }}>{f.original_name}</a> : f.original_name}</td><td className="small muted">{f.job_number} · {f.sha256.slice(0, 16)}…</td></tr>)}</tbody></table></div>
  </>);
}

export function Customers() {
  const [q, setQ] = useState('');
  const { data, error } = useData(() => get(`/customers?q=${encodeURIComponent(q)}`), [q]);
  return (<div className="card"><h1>Customers</h1><SearchBox q={q} setQ={setQ} placeholder="Name or phone" /><Err e={error} />
    <div className="list">{(data || []).map((c) => <Link key={c.id} className="item" to={`/customers/${c.id}`}><span><b>{c.name}</b><div className="small muted">{c.phone}</div></span><span className="small muted">{c.vehicles} vehicle(s) · {c.jobs} job(s)</span></Link>)}</div></div>);
}

export function Customer() {
  const { id } = useParams(); const canExport = ['owner', 'receptionist'].includes(me().role);
  const { data: c, error, reload } = useData(() => get(`/customers/${id}`), [id]);
  const [email, setEmail] = useState(null); const [msg, setMsg] = useState(null);
  if (error) return <Err e={error} />;
  if (!c) return <p className="muted">Loading…</p>;
  const saveEmail = async (t, em) => { try { await write('PATCH', `/customers/${c.id}`, { name: c.name, phone: c.phone, address: c.address, notes: c.notes, email: em, email_token: t }); setMsg('Email confirmed. Job cards, quotes and invoices will be emailed.'); setEmail(null); reload(); } catch (x) { setMsg(x.message); } };
  return (<>
    <div className="card"><div className="row between"><h1>{c.name}</h1>
      {canExport && <button className="btn ghost" onClick={() => download(`/customers/${c.id}/export`, `customer-${c.name}.tar.gz`).catch((x) => alert(x.message))}>⬇ Export all their data & files</button>}</div>
      <p>{[c.phone, c.address].filter(Boolean).join(' · ')}</p>
      {msg && <div className="ok">{msg}</div>}
      {canExport && <EmailConfirm label="Email" email={email ?? c.email ?? ''} verified={email === null && !!c.email_verified} onEmail={setEmail} onVerified={saveEmail} />}
      {!canExport && c.email && <p>{c.email}</p>}</div>
    <div className="card list"><h2>Vehicles & devices</h2>{c.vehicles.map((v) => <Link key={v.id} className="item" to={`/vehicles/${v.id}`}><span>{vehicleName(v)} {v.plate}</span><span className="small muted">{v.vin}</span></Link>)}</div>
    <div className="card list"><h2>Jobs</h2>{c.jobs.map((j) => <Link key={j.id} className="item" to={`/jobs/${j.id}`}><span><b>{j.number}</b></span><span><Chip status={j.status} /> <span className="small muted">{when(j.created_at)}</span></span></Link>)}
      {canExport && <div className="row" style={{ marginTop: 8 }}><Link className="btn sm" to={`/check-in?customer=${c.id}`}>➕ Check in another car / device</Link></div>}</div>
    {(c.sales || []).length > 0 && <div className="card list"><h2>Purchases from the store</h2>{c.sales.map((s) => <Link key={s.id} className="item" to={`/sales/${s.id}`}><span><b>{s.number}</b></span>
      <span className="small">{money(s.total)} {s.balance > 0.009 ? <b style={{ color: 'var(--red)' }}>owes {money(s.balance)}</b> : <span className="muted">paid</span>} · {when(s.created_at)}</span></Link>)}</div>}
  </>);
}
