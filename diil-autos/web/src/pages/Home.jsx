import { useState } from 'react';
import { Link } from 'react-router-dom';
import { get, write, me, money, when, vehicleName, PLACE_NAME } from '../api.js';
import { Chip, Err, useData } from '../components/ui.jsx';
import { Dashboard } from '../App.jsx';

/** Each role's own start page. */
export default function Home() {
  const role = me()?.role;
  const [k, setK] = useState(0); const bump = () => setK((x) => x + 1); // lists refresh after a hand-over is accepted
  const body = role === 'technician' ? <JobList title="🔧 My jobs" url="/jobs?mine=1" empty="No jobs with you. Accept a hand-over from the store to start." />
    : role === 'storekeeper' ? <StoreHome /> : role === 'cashier' ? <TillHome /> : role === 'receptionist' ? <ReceptionHome /> : <Dashboard />;
  return <>{role !== 'cashier' && <Handovers onChange={bump} />}{['owner', 'receptionist'].includes(role) && <Enquiries />}<div key={k}>{body}</div></>;
}

/** Messages from the public page; shown until marked as handled. */
function Enquiries() {
  const { data, reload } = useData(() => get('/enquiries'), []);
  const open = (data || []).filter((e) => e.status === 'new');
  if (!open.length) return null;
  const wa = (p) => String(p || '').replace(/\D/g, '').replace(/^0/, '234');
  return (<div className="card handover"><h2>📩 Website enquiries ({open.length})</h2>
    {open.map((e) => <div key={e.id} className="row between" style={{ borderTop: '1px solid var(--line)', padding: '8px 0', alignItems: 'flex-start' }}>
      <span style={{ flex: 1 }}><b>{e.name}</b> <span className="pill">{e.kind === 'auction' ? 'Car auction bidding' : e.kind === 'repair' ? 'Repair / installation' : 'Other'}</span>
        <div className="small">{[e.phone, e.email].filter(Boolean).join(' · ')} · {when(e.created_at)}</div>
        {(e.car || e.budget) && <div className="small"><b>{e.car}</b>{e.budget ? ` · budget ${e.budget}` : ''}</div>}
        {e.message && <div className="small muted">{e.message}</div>}</span>
      <span className="row">{e.phone && <a className="btn sm green" href={`https://wa.me/${wa(e.phone)}`} target="_blank" rel="noreferrer">WhatsApp</a>}
        {e.phone && <a className="btn sm ghost" href={`tel:${e.phone}`}>Call</a>}
        <button className="btn sm ghost" onClick={() => write('POST', `/enquiries/${e.id}/done`).then(reload)}>✔ Handled</button></span></div>)}
  </div>);
}

/** Reception: find a returning customer, see their history, check in again or add a new car / device. */
function CustomerFinder() {
  const [q, setQ] = useState(''); const [found, setFound] = useState(null); const [c, setC] = useState(null); const [err, setErr] = useState(null);
  const search = async (e) => { e.preventDefault(); setErr(null); setC(null); try { setFound(q.trim().length >= 2 ? await get(`/search?q=${encodeURIComponent(q.trim())}`) : null); } catch (x) { setErr(x); } };
  const open = async (id) => { try { setC(await get(`/customers/${id}`)); setFound(null); } catch (x) { setErr(x); } };
  return (<div className="card"><h2>🔎 Returning customer</h2>
    <form className="row" onSubmit={search}><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, phone, plate or VIN" style={{ flex: 1, minWidth: 200 }} /><button className="btn">Find</button></form>
    <Err e={err} />
    {found && <div className="list" style={{ marginTop: 8 }}>
      {found.customers.map((x) => <a key={x.id} href="#" className="item" onClick={(e) => { e.preventDefault(); open(x.id); }}><span>👤 {x.name}</span><span className="muted">{x.phone}</span></a>)}
      {found.vehicles.map((v) => <a key={v.id} href="#" className="item" onClick={async (e) => { e.preventDefault(); const full = await get(`/vehicles/${v.id}`); open(full.customer_id); }}><span>🚗 {vehicleName(v)} {v.plate}</span><span className="muted">{v.customer_name}</span></a>)}
      {!found.customers.length && !found.vehicles.length && <p className="muted">Nobody found. <Link to="/check-in">Check in a new customer</Link></p>}</div>}
    {c && <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
      <div className="row between"><b style={{ fontSize: 17 }}><Link to={`/customers/${c.id}`}>{c.name}</Link></b><span className="small">{[c.phone, c.email].filter(Boolean).join(' · ')}</span></div>
      <div className="small muted" style={{ margin: '4px 0 8px' }}>{c.jobs.length} job(s) · {(c.sales || []).length} purchase(s){c.jobs[0] ? ` · last visit ${when(c.jobs[0].created_at)}` : ''}</div>
      {c.vehicles.map((v) => <div key={v.id} className="row between item"><span>{v.kind === 'device' ? '🔌' : '🚗'} <b>{vehicleName(v)}</b> {v.plate} <span className="small muted">{c.jobs.filter((j) => j.vehicle_id === v.id).length} job(s)</span></span>
        <Link className="btn sm" to={`/check-in?customer=${c.id}&vehicle=${v.id}`}>Check in again</Link></div>)}
      <div className="row" style={{ marginTop: 8 }}><Link className="btn sm ghost" to={`/check-in?customer=${c.id}`}>➕ New car / device for {c.name.split(' ')[0]}</Link>
        <Link className="btn sm ghost" to={`/customers/${c.id}`}>Full history</Link></div>
    </div>}
  </div>);
}

const what = (j) => `${vehicleName(j)}${j.plate ? ` · ${j.plate}` : ''}`;

/** Cars / devices being handed to me (accept = I have it now) and the ones I sent. */
export function Handovers({ jobId, onChange }) {
  const { data, error, reload } = useData(() => get('/handovers'), []);
  const [err, setErr] = useState(null);
  const act = async (url) => { setErr(null); try { await write('POST', url); reload(); onChange?.(); } catch (x) { setErr(x); } };
  if (error) return <Err e={error} />;
  const inc = (data?.incoming || []).filter((h) => !jobId || h.job_id === jobId);
  const out = (data?.outgoing || []).filter((h) => !jobId || h.job_id === jobId);
  if (!inc.length && !out.length) return null;
  return (<div className="card handover"><h2>🤝 Hand-overs</h2><Err e={err} />
    {inc.map((h) => <div key={h.id} className="row between" style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
      <span><Link to={`/jobs/${h.job_id}`}><b>{h.number}</b></Link> · {what(h)}<br />
        <span className="small">From {PLACE_NAME[h.from_place] || h.from_place} ({h.from_name}) → <b>{PLACE_NAME[h.to_place]}</b>{h.to_name ? ` (${h.to_name})` : ''}{h.note ? ` · “${h.note}”` : ''} · {when(h.created_at)}</span></span>
      <button className="btn green" onClick={() => act(`/handovers/${h.id}/accept`)}>✔ I have it: accept</button></div>)}
    {out.map((h) => <div key={h.id} className="row between" style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
      <span><Link to={`/jobs/${h.job_id}`}><b>{h.number}</b></Link> · {what(h)}<br /><span className="small muted">Sent to {PLACE_NAME[h.to_place]}{h.to_name ? ` (${h.to_name})` : ''}, waiting for them to accept · {when(h.created_at)}</span></span>
      <button className="btn sm ghost" onClick={() => act(`/handovers/${h.id}/cancel`)}>Cancel</button></div>)}
  </div>);
}

function JobList({ title, url, empty, extra, action, filter }) {
  const { data: all, error, reload } = useData(() => get(url), [url]);
  const data = filter && all ? all.filter(filter) : all;
  return (<div className="card list"><h2>{title}</h2><Err e={error} />
    {(data || []).length ? data.map((j) => <div key={j.id} className="row between item">
      <Link to={`/jobs/${j.id}`} style={{ flex: 1 }}><b>{j.number}</b> · {what(j)} <Chip status={j.status} />
        <div className="small muted">{j.customer_name}{j.complaint ? ` · ${j.complaint.slice(0, 80)}` : ''}{extra ? ` · ${extra(j)}` : ''}</div></Link>
      {action?.(j, reload)}</div>) : <p className="muted">{empty}</p>}
  </div>);
}

function ReceptionHome() {
  const [err, setErr] = useState(null);
  const toCashier = async (j, reload) => {
    setErr(null);
    const who = prompt(`Who is collecting ${j.number}? Check their release code / ID first.`, j.customer_name);
    if (who == null) return;
    try { await write('POST', `/jobs/${j.id}/to-cashier`, { collected_by: who }); alert('Sent to the cashier. The store manager has been told to bring it out.'); reload(); } catch (x) { setErr(x); }
  };
  return (<>
    <Err e={err} />
    <div className="row" style={{ marginBottom: 12 }}><Link className="btn" to="/check-in" style={{ fontSize: 17, padding: '12px 18px' }}>➕ Check in a new customer</Link>
      <Link className="btn ghost" to="/sales" style={{ fontSize: 17, padding: '12px 18px' }}>🛒 Sell from the store</Link></div>
    <CustomerFinder />
    <JobList title="✅ Ready: customer can collect" url="/jobs?status=ready" empty="Nothing ready yet." extra={(j) => `${j.customer_phone || ''}${j.balance !== undefined ? ` · balance ${money(j.balance)}` : ''}`}
      action={(j, reload) => <span className="row"><Link className="btn sm green" to={`/jobs/${j.id}#pay`}>Take payment & release</Link>
        {!j.at_cashier_at && <button className="btn sm ghost" onClick={() => toCashier(j, reload)}>Send to cashier</button>}</span>} />
    <JobList title="⏱ Wait & take: customer is waiting" url="/jobs?status=open" empty="No one waiting." filter={(j) => j.wait_take} extra={(j) => `${PLACE_NAME[j.custody] || ''} · in ${when(j.created_at)}`} />
    <JobList title="🛎️ Still at reception" url="/jobs?custody=reception" empty="Nothing waiting at reception." extra={(j) => `checked in ${when(j.created_at)}`} />
    <JobList title="⏳ Quotes to approve" url="/jobs?status=awaiting_approval" empty="No quotes waiting." extra={(j) => j.customer_phone || ''} />
  </>);
}

function StoreHome() {
  const low = useData(() => get('/stock'), []);
  const lows = (low.data || []).filter((i) => i.low);
  return (<>
    <JobList title="🚗 Bring out: customer is paying to collect" url="/jobs?at_cashier=1" empty="Nobody waiting to collect." extra={(j) => PLACE_NAME[j.custody]} />
    <JobList title="📦 In the store" url="/jobs?custody=store" empty="Nothing in the store." extra={(j) => (j.technician_name ? `tech: ${j.technician_name}` : 'no technician yet')} />
    <JobList title="🔧 In the workshop" url="/jobs?custody=workshop" empty="Nothing in the workshop." extra={(j) => j.custody_user_name || ''} />
    <div className="card list"><div className="row between"><h2>⚠️ Low stock</h2><Link className="btn sm" to="/stock?tab=receive">Receive stock</Link></div>
      {lows.length ? lows.map((i) => <div key={i.id} className="item"><span>{i.name} <span className="muted small">{i.part_number}</span></span><b style={{ color: 'var(--red)' }}>{i.qty} {i.unit}</b></div>) : <p className="muted">Nothing low.</p>}</div>
  </>);
}

function TillHome() {
  const d = useData(() => get('/dashboard'), []);
  return (<>
    <div className="grid" style={{ marginBottom: 14 }}>
      {d.data?.today?.takings !== undefined && <div className="stat"><b>{money(d.data.today.takings)}</b>Taken today</div>}
      {d.data?.unpaid !== undefined && <div className="stat"><b>{money(d.data.unpaid)}</b>Owed by customers</div>}
    </div>
    <JobList title="💳 Customers at the till" url="/jobs?at_cashier=1" empty="Nobody sent to you yet. Reception sends customers here when they come to collect."
      extra={(j) => `balance ${money(j.balance)} · sent ${when(j.at_cashier_at)}`} action={(j) => <Link className="btn sm" to={`/jobs/${j.id}#pay`}>Take payment</Link>} />
    <JobList title="✅ Ready for pickup" url="/jobs?status=ready" empty="Nothing ready." extra={(j) => (j.balance !== undefined ? `balance ${money(j.balance)}` : '')} />
  </>);
}
