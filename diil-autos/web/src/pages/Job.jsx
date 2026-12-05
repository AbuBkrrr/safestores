import { useEffect, useState } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { get, write, post, upload, uuid, me, money, when, vehicleName, openFile, PLACE_NAME } from '../api.js';
import { Chip, Err, Field, Photo, useData, CameraButton, QrScanner } from '../components/ui.jsx';
import { Handovers } from './Home.jsx';

// Next steps, and who takes them: technicians move the work, reception records the customer's answer.
const TECH = ['owner', 'technician']; const FRONT = ['owner', 'receptionist'];
const NEXT = {
  received: [['diagnosing', 'Start diagnosis', TECH]],
  diagnosing: [['awaiting_approval', 'Send quote to the customer (email / WhatsApp to approve)', FRONT]],
  awaiting_approval: [['cancelled', 'Customer declined', FRONT]],
  approved: [['in_progress', 'Start work', TECH]],
  in_progress: [['quality_check', 'Work done → quality check', TECH]],
  quality_check: [['ready', 'Passed → job done, ready for pickup', TECH], ['in_progress', 'Back to work', TECH]],
  ready: [], released: [], cancelled: [],
};
const KIND_LABEL = { photo: 'Photo', ecu_original: 'ECU original read', ecu_modified: 'ECU written file', key_data: 'Key data', device_file: 'Device file', diagnostic: 'Diagnostic report', document: 'Document', other: 'Other' };

export default function Job() {
  const { id } = useParams(); const [sp] = useSearchParams();
  const u = me(); const is = (...r) => r.includes(u.role);
  const prices = is('owner', 'receptionist', 'cashier'); // the money is for the owner and the front desk
  const tech = is('owner', 'technician'); const front = is('owner', 'receptionist'); const cash = is('owner', 'cashier', 'receptionist'); const store = is('owner', 'storekeeper'); // reception also takes payment and checks cars out
  useEffect(() => { if (window.location.hash === '#pay') setTimeout(() => document.getElementById('pay')?.scrollIntoView({ behavior: 'smooth' }), 400); }, []);
  const { data: j, error, reload } = useData(() => get(`/jobs/${id}`), [id]);
  const staff = useData(() => get('/users'), []);
  const [err, setErr] = useState(null); const [msg, setMsg] = useState(sp.get('new') ? 'Job card created. Print the tags, share the job card with the customer, and hand it to the store manager.' : null);
  const act = async (fn, okMsg) => { setErr(null); try { const r = await fn(); setMsg(r?.queued ? 'Saved on this device; it will be sent when the internet is back.' : okMsg || null); reload(); } catch (x) { setErr(x); } };

  const [tab, setTab] = useState(() => (window.location.hash === '#pay' || u.role === 'cashier' ? 'bill' : 'overview'));
  if (error) return <Err e={error} />;
  if (!j) return <p className="muted">Loading…</p>;
  const TABS = [
    { k: 'overview', t: '📍 Overview', show: true },
    { k: 'bill', t: !prices ? '🧰 Quote items' : '💳 Quote & payment', show: true, n: j.balance > 0.009 && cash ? '!' : null },
    { k: 'work', t: '💾 Device data, ECU & keys', show: tech, n: (j.ecu.length + j.keys.length + j.files.filter((f) => f.kind === 'device_file').length) || null },
    { k: 'files', t: '📷 Photos & files', show: u.role !== 'cashier', n: j.files.filter((f) => f.kind !== 'device_file').length || null },
    { k: 'tags', t: '🏷️ Tags', show: front || store, n: j.tags.length || null },
    { k: 'notes', t: u.role === 'owner' ? '🕘 History' : '📝 Notes', show: true, n: j.events.length || null },
  ];
  const closed = ['released', 'cancelled'].includes(j.status);
  const wa = String(j.customer_phone || '').replace(/\D/g, '').replace(/^0/, '234');

  return (<>
    {j._offline && <div className="warn">Offline: this is the last saved copy of this job.</div>}
    {msg && <div className="ok">{msg}</div>}<Err e={err} />
    <div className="card">
      <div className="row between"><h1 style={{ margin: 0 }}>{j.number} <Chip status={j.status} />{!!j.wait_take && <span className="pill" style={{ marginLeft: 8, fontSize: 13 }}>⏱ Wait & take</span>}</h1>
        <div className="row noprint">
          {(front || store) && <Link className="btn sm ghost" to={`/print/${j.id}/labels`}>🏷️ Print tags</Link>}
          {front && <Link className="btn sm ghost" to={`/print/${j.id}/slip`}>🧾 Job card / slip</Link>}
          {front && <Link className="btn sm ghost" to={`/print/${j.id}/invoice`}>Invoice</Link>}
          {front && <Share j={j} act={act} />}
                {cash && j.paid > 0 && <Link className="btn sm" to={`/print/${j.id}/receipt`}>🧾 Print receipt</Link>}
        </div></div>
      <div className="grid" style={{ marginTop: 10 }}>
        <div><b><Link to={`/vehicles/${j.vehicle_id}`}>{vehicleName(j)}</Link></b><div className="muted small">{[j.plate, j.vin && `VIN ${j.vin}`, j.color].filter(Boolean).join(' · ')}</div></div>
        {u.role !== 'technician' && <div><b>{front || cash ? <Link to={`/customers/${j.customer_id}`}>{j.customer_name}</Link> : j.customer_name}</b><div className="small">{j.customer_phone} {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div>
          {j.customer_email && <div className="small">{j.customer_email} {j.customer_email_verified ? <span className="pill ok-pill">✔ confirmed</span> : <Link to={`/customers/${j.customer_id}`} className="pill">not confirmed: confirm</Link>}</div>}</div>}
        <div className="small">In: {when(j.created_at)}<br />Promised: {when(j.promised_at)}{j.mileage && <><br />Mileage: {j.mileage} km · Fuel {j.fuel_level || '—'}</>}</div>
      </div>
      {j.complaint && <p><b>Complaint:</b> {j.complaint}</p>}
      {(j.items_left || j.damage_notes) && <p className="small">{j.items_left && <>Items in car: {j.items_left}. </>}{j.damage_notes && <>Damage on arrival: {j.damage_notes}</>}</p>}
      {!closed && <div className="row noprint">{(NEXT[j.status] || []).filter(([, , who]) => who.includes(u.role)).map(([s, t]) => <button key={s} className={`btn ${s === 'cancelled' ? 'red' : ''}`}
        onClick={() => act(() => write('POST', `/jobs/${j.id}/status`, { status: s }))}>{t}</button>)}
        {front && ['received', 'diagnosing', 'awaiting_approval'].includes(j.status) && j.items.length > 0 && <ApproveFor j={j} done={(m) => act(async () => m, m)} />}
        {j.status !== 'cancelled' && ['owner', 'receptionist'].includes(u.role) && j.status !== 'awaiting_approval' && <button className="btn ghost" style={{ color: "var(--red)", borderColor: "var(--red)" }}
          onClick={() => confirm('Cancel this job?') && act(() => write('POST', `/jobs/${j.id}/status`, { status: 'cancelled', note: prompt('Why?') || '' }))}>Cancel job</button>}
        {j.status === 'ready' && front && !j.at_cashier_at && <button className="btn green" onClick={() => { const who = prompt('Who is collecting? Check their release code / ID first.', j.customer_name); if (who != null) act(() => write('POST', `/jobs/${j.id}/to-cashier`, { collected_by: who }), 'Sent to the cashier; the store manager is bringing it out.'); }}>Customer is here → send to cashier</button>}
        {j.status === 'ready' && j.at_cashier_at && <span className="pill ok-pill">Customer sent to the cashier {when(j.at_cashier_at)}</span>}</div>}
    </div>

    <Handovers jobId={j.id} onChange={reload} />
    {/* One section at a time, so the page stays tidy. */}
    <div className="tabs job-tabs noprint">{TABS.filter((x) => x.show).map((x) => <button key={x.k} className={tab === x.k ? 'on' : ''} onClick={() => setTab(x.k)}>{x.t}{x.n ? <span className="tab-n">{x.n}</span> : null}</button>)}</div>
    {tab === 'overview' && <>
      <Custody j={j} staff={staff.data || []} act={act} u={u} />
      {is('cashier', 'receptionist') && j.status === 'ready' && <VerifyCard j={j} />}
      <div className="grid">
        {(front || store) && <Assign j={j} staff={staff.data || []} act={act} />}
        {u.role !== 'cashier' && <div className="card"><h2>Diagnosis / faults confirmed</h2><Diagnosis j={j} act={act} disabled={!tech} /></div>}
      </div>
    </>}
    {tab === 'bill' && <>
      {!prices && <Lines j={j} act={act} closed={closed} canAdd={is('technician', 'storekeeper')} tech={is('technician')} />}
      {prices && <Quote j={j} act={act} canEdit={!closed && (tech || front || store)} owner={u.role === 'owner'} front={front} />}
      {cash && <Pay j={j} act={act} owner={u.role === 'owner'} canPay={cash} />}
    </>}
    {tab === 'work' && <><DeviceFiles j={j} act={act} tech={tech} /><Ecu j={j} act={act} tech={tech} /><Keys j={j} act={act} tech={tech} /></>}
    {tab === 'files' && <Files j={j} act={act} tech={tech} />}
    {tab === 'tags' && <Tags j={j} act={act} />}
    {tab === 'notes' && <Timeline j={j} act={act} owner={u.role === 'owner'} />}
  </>);
}

function Assign({ j, staff, act }) {
  const [bay, setBay] = useState(j.bay || '');
  return (<div className="card"><h2>Who & where</h2>
    <Field label="Technician"><select value={j.technician_id || ''} onChange={(e) => act(() => write('PATCH', `/jobs/${j.id}`, { technician_id: e.target.value || null }))}>
      <option value="">— not assigned —</option>{staff.filter((s) => s.active && s.role === 'technician').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
    <Field label="Kept at (bay / shelf)"><div className="row"><input value={bay} onChange={(e) => setBay(e.target.value)} style={{ flex: 1 }} />
      <button className="btn sm" onClick={() => act(() => write('PATCH', `/jobs/${j.id}`, { bay }), 'Location saved')}>Save</button></div></Field>
  </div>);
}

function Diagnosis({ j, act, disabled }) {
  const [d, setD] = useState(j.diagnosis || '');
  return (<><textarea value={d} onChange={(e) => setD(e.target.value)} disabled={disabled} placeholder="Fault codes, findings, what needs doing…" style={{ minHeight: 110 }} />
    {!disabled && <button className="btn sm" style={{ marginTop: 6 }} onClick={() => act(() => write('PATCH', `/jobs/${j.id}`, { diagnosis: d }), 'Diagnosis saved')}>Save diagnosis</button>}</>);
}

/** The bill. Anyone at the front can add lines; only the owner sets prices; reception and the owner give discounts. */
function Quote({ j, act, canEdit, owner, front }) {
  const unpriced = j.items.filter((i) => !(i.unit_price > 0)).length;
  const { data: cfg } = useData(() => get('/settings'), []);
  const [disc, setDisc] = useState(String(j.discount_pct || ''));
  return (<div className="card"><h2>Quote / bill</h2>
    {unpriced > 0 && <div className="warn">{unpriced} line{unpriced > 1 ? 's' : ''} without a price: set it in the store list{owner ? ' or here' : ' (owner / store manager)'}. The quote can be sent to the customer once every line is priced.</div>}
    <div className="scroll"><table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Amount</th><th /></tr></thead><tbody>
      {j.items.map((i) => <tr key={i.id}><td>{i.description} <span className="muted small">{i.kind}</span></td>
        <td>{owner && canEdit ? <input key={`q${i.qty}`} type="number" min="0.01" step="any" defaultValue={i.qty} style={{ width: 70 }} onBlur={(e) => Number(e.target.value) !== i.qty && act(() => write('PATCH', `/items/${i.id}`, { qty: Number(e.target.value) }))} /> : i.qty}</td>
        <td>{owner && canEdit
          ? <input key={`p${i.unit_price}`} type="number" min="0" step="any" defaultValue={i.unit_price || ''} placeholder="Set price" style={{ width: 110, borderColor: i.unit_price > 0 ? undefined : 'var(--red)' }}
              onBlur={(e) => e.target.value !== '' && Number(e.target.value) !== i.unit_price && act(() => write('PATCH', `/items/${i.id}`, { unit_price: Number(e.target.value) }), 'Price saved.')} />
          : i.unit_price > 0 ? money(i.unit_price) : <span className="small" style={{ color: 'var(--red)' }}>needs price</span>}</td>
        <td>{money(i.qty * i.unit_price)}</td>
        <td>{owner && canEdit && <button className="btn sm ghost" onClick={() => act(() => write('DELETE', `/items/${i.id}`))}>✕</button>}</td></tr>)}
      {j.discount > 0 && <><tr><td colSpan={3}>Subtotal</td><td>{money(j.subtotal)}</td><td /></tr>
        <tr><td colSpan={3}>Discount ({j.discount_pct}%)</td><td>-{money(j.discount)}</td><td /></tr></>}
      <tr><td colSpan={3}><b>Total</b></td><td><b>{money(j.total)}</b></td><td /></tr>
      <tr><td colSpan={3}>Paid</td><td>{money(j.paid)}</td><td /></tr>
      <tr><td colSpan={3}><b>Balance</b></td><td><b style={{ color: j.balance > 0 ? 'var(--red)' : 'var(--green)' }}>{money(j.balance)}</b></td><td /></tr>
    </tbody></table></div>
    {canEdit && front && (owner || cfg?.max_discount_pct > 0) && <form className="row" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); act(() => post(`/jobs/${j.id}/discount`, { pct: Number(disc || 0) }), 'Discount saved.'); }}>
      <label className="small" style={{ margin: 0 }}>Discount %</label>
      <input type="number" min="0" max={owner ? 100 : cfg?.max_discount_pct} step="any" value={disc} onChange={(e) => setDisc(e.target.value)} style={{ width: 90 }} />
      <button className="btn sm ghost">Apply</button>
      {!owner && <span className="small muted">up to {cfg?.max_discount_pct}% (set by the owner)</span>}</form>}
    {canEdit && <StorePick j={j} act={act} owner={owner} prices />}
    {j.approved_at && <p className="small muted">✅ Approved by the customer {when(j.approved_at)} ({j.approved_by}).</p>}
  </div>);
}

function Ecu({ j, act, tech }) {
  const blank = { ecu_type: '', part_number: '', hw_version: '', sw_version: '', operation: '', tool: '', notes: '' };
  const [f, setF] = useState(blank); const [orig, setOrig] = useState(null); const [mod, setMod] = useState(null); const [open, setOpen] = useState(false);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    await act(async () => {
      const o = orig ? await upload({ id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, kind: 'ecu_original', label: `${f.ecu_type || 'ECU'} original read` }, orig) : null;
      const m = mod ? await upload({ id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, kind: 'ecu_modified', label: `${f.ecu_type || 'ECU'} written file` }, mod) : null;
      return write('POST', '/ecu', { id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, ...f, original_file_id: o?.id || null, modified_file_id: m?.id || null });
    }, 'Brainbox record saved, with its files fingerprinted.');
    setF(blank); setOrig(null); setMod(null); setOpen(false);
  };
  const fileName = (fid) => j.files.find((x) => x.id === fid);
  return (<div className="card"><div className="row between"><h2>🧠 Brainbox (ECU) work</h2>{tech && <button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Close' : '+ Add record'}</button>}</div>
    {j.ecu.map((e) => <div key={e.id} style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
      <b>{e.operation || 'ECU work'}</b> · {[e.ecu_type, e.part_number && `P/N ${e.part_number}`, e.hw_version && `HW ${e.hw_version}`, e.sw_version && `SW ${e.sw_version}`, e.tool].filter(Boolean).join(' · ')}
      <div className="small">{[['Original', e.original_file_id], ['Written', e.modified_file_id]].filter(([, x]) => x).map(([t, x]) => { const a = fileName(x); return <span key={x} style={{ marginRight: 12 }}>{t}: {tech ? <a href="#" onClick={(ev) => { ev.preventDefault(); openFile(x, a?.original_name).catch((er) => alert(er.message)); }}>{a?.original_name || 'file'}</a> : a?.original_name} <span className="muted">SHA-256 {a?.sha256?.slice(0, 12)}…</span></span>; })}</div>
      {e.notes && <div className="small muted">{e.notes}</div>}</div>)}
    {!j.ecu.length && !open && <p className="muted small">No brainbox work recorded.</p>}
    {open && <form onSubmit={save} style={{ marginTop: 10 }}>
      <div className="grid">
        <Field label="Operation"><input value={f.operation} onChange={s('operation')} list="ecu-ops" placeholder="Read, clone, immo off, key learning…" />
          <datalist id="ecu-ops">{['Read & backup', 'Clone', 'Repair', 'Virginize', 'Immobilizer off', 'Key learning', 'Remap / tune', 'Mileage correction', 'Software update'].map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="ECU type / model"><input value={f.ecu_type} onChange={s('ecu_type')} placeholder="Bosch ME17, Denso 89661…" /></Field>
        <Field label="Part number"><input value={f.part_number} onChange={s('part_number')} /></Field>
        <Field label="Hardware version"><input value={f.hw_version} onChange={s('hw_version')} /></Field>
        <Field label="Software version"><input value={f.sw_version} onChange={s('sw_version')} /></Field>
        <Field label="Tool used"><input value={f.tool} onChange={s('tool')} list="tools" /><datalist id="tools">{['Autel IM608', 'Xhorse VVDI', 'KTAG', 'KESS', 'Launch X431', 'Orange5', 'CG Pro', 'Tango'].map((x) => <option key={x} value={x} />)}</datalist></Field>
      </div>
      <div className="grid">
        <Field label="Original file (read BEFORE any work)"><input type="file" onChange={(e) => setOrig(e.target.files[0])} /></Field>
        <Field label="Written / modified file"><input type="file" onChange={(e) => setMod(e.target.files[0])} /></Field>
      </div>
      <Field label="Notes"><textarea value={f.notes} onChange={s('notes')} /></Field>
      <button className="btn">Save brainbox record</button></form>}
  </div>);
}

function Keys({ j, act, tech }) {
  const blank = { key_type: '', transponder: '', keys_made: 1, keys_total: '', tool: '', secret: '', notes: '' };
  const [f, setF] = useState(blank); const [open, setOpen] = useState(false); const [shown, setShown] = useState({});
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const reveal = async (k) => { try { const r = await get(`/keys/${k.id}/secret`); setShown({ ...shown, [k.id]: r.secret || '(none)' }); } catch (x) { alert(x.message); } };
  return (<div className="card"><div className="row between"><h2>🔑 Keys</h2>{tech && <button className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Close' : '+ Add record'}</button>}</div>
    {j.keys.map((k) => <div key={k.id} style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
      <b>{k.keys_made} × {k.key_type || 'key'}</b> {k.transponder && `· ${k.transponder}`} {k.tool && `· ${k.tool}`} {k.keys_total != null && `· car now has ${k.keys_total} key(s)`}
      {k.has_secret && tech && <div className="small">PIN / immo data: {shown[k.id] ? <code>{shown[k.id]}</code> : <a href="#" onClick={(e) => { e.preventDefault(); reveal(k); }}>show (logged)</a>}</div>}
      {k.notes && <div className="small muted">{k.notes}</div>}</div>)}
    {!j.keys.length && !open && <p className="muted small">No key work recorded.</p>}
    {open && <form onSubmit={async (e) => { e.preventDefault(); await act(() => write('POST', '/keys', { id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, ...f }), 'Key record saved (PIN encrypted).'); setF(blank); setOpen(false); }} style={{ marginTop: 10 }}>
      <div className="grid">
        <Field label="Key type"><input value={f.key_type} onChange={s('key_type')} list="ktypes" /><datalist id="ktypes">{['Smart / proximity', 'Flip key', 'Remote head key', 'Blade only', 'Card'].map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="Transponder chip"><input value={f.transponder} onChange={s('transponder')} placeholder="ID46, ID48, H chip, Hitag Pro…" /></Field>
        <Field label="Keys made"><input value={f.keys_made} onChange={s('keys_made')} type="number" min="0" /></Field>
        <Field label="Keys the car has now"><input value={f.keys_total} onChange={s('keys_total')} type="number" min="0" /></Field>
        <Field label="Tool used"><input value={f.tool} onChange={s('tool')} /></Field>
        <Field label="PIN / immobilizer code (encrypted)"><input value={f.secret} onChange={s('secret')} autoComplete="off" /></Field>
      </div>
      <Field label="Notes"><textarea value={f.notes} onChange={s('notes')} /></Field>
      <button className="btn">Save key record</button></form>}
  </div>);
}

function Files({ j, act, tech }) {
  const [kind, setKind] = useState('photo');
  const photos = j.files.filter((f) => f.kind === 'photo'); const others = j.files.filter((f) => !['photo', 'device_file'].includes(f.kind));
  const add = (e) => { const files = [...e.target.files]; e.target.value = ''; act(async () => { let last; for (const f of files) last = await upload({ id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, kind, label: KIND_LABEL[kind] }, f); return last; }, 'Saved.'); };
  return (<div className="card"><h2>📁 Photos & files</h2>
    <div className="photos">{photos.map((p) => <Photo key={p.id} id={p.id} />)}</div>
    {others.length > 0 && <table style={{ marginTop: 8 }}><tbody>{others.map((f) => <tr key={f.id}><td>{KIND_LABEL[f.kind]}</td>
      <td>{(tech || !['ecu_original', 'ecu_modified', 'key_data', 'device_file'].includes(f.kind)) ? <a href="#" onClick={(e) => { e.preventDefault(); openFile(f.id, f.original_name).catch((x) => alert(x.message)); }}>{f.original_name}</a> : f.original_name}</td>
      <td className="small muted">{(f.size / 1024).toFixed(1)} KB · SHA-256 {f.sha256.slice(0, 12)}…</td><td className="small">{when(f.created_at)}</td></tr>)}</tbody></table>}
    <div className="row noprint" style={{ marginTop: 10 }}>
      <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 200 }}>{Object.entries(KIND_LABEL).filter(([k]) => k !== 'device_file').filter(([k]) => tech || !['ecu_original', 'ecu_modified', 'key_data', 'device_file'].includes(k)).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
      {kind === 'photo' && <CameraButton label="📷 Camera" onPhoto={(f) => act(() => upload({ id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, kind: 'photo', label: 'Photo' }, f), 'Photo saved.')} />}
      <input type="file" multiple accept={kind === 'photo' ? 'image/*' : undefined} onChange={add} style={{ flex: 1 }} />
    </div>
  </div>);
}

// Data taken off the customer's device (memory / flash dumps, EEPROM reads,
// backups, logs…): any file type, kept with this job and the vehicle.
function DeviceFiles({ j, act, tech }) {
  const [label, setLabel] = useState(''); const [files, setFiles] = useState([]); const [busy, setBusy] = useState(false);
  const list = j.files.filter((f) => f.kind === 'device_file');
  const save = async (e) => {
    e.preventDefault(); if (!files.length) return;
    setBusy(true);
    await act(async () => { let last; for (const f of files) last = await upload({ id: uuid(), vehicle_id: j.vehicle_id, job_id: j.id, kind: 'device_file', label: label || f.name }, f); return last; },
      `${files.length} device file(s) saved and fingerprinted.`);
    setBusy(false); setFiles([]); setLabel(''); e.target.reset();
  };
  return (<div className="card"><h2>💾 Device files</h2>
    <p className="small muted">Files read from the device brought in: memory / flash / EEPROM dumps, backups, logs, configs. Any file type, up to 200 MB each. Only technicians and the owner can download them.</p>
    {list.length > 0 && <div className="scroll"><table><thead><tr><th>File</th><th>Description</th><th>Size</th><th>Fingerprint (SHA-256)</th><th>Added</th></tr></thead><tbody>
      {list.map((f) => <tr key={f.id}>
        <td>{tech ? <a href="#" onClick={(e) => { e.preventDefault(); openFile(f.id, f.original_name).catch((x) => alert(x.message)); }}>⬇ {f.original_name}</a> : f.original_name}</td>
        <td>{f.label !== f.original_name ? f.label : ''}</td><td className="small">{f.size > 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${(f.size / 1024).toFixed(1)} KB`}</td>
        <td className="small"><code title={f.sha256}>{f.sha256.slice(0, 16)}…</code></td><td className="small">{when(f.created_at)}</td></tr>)}
    </tbody></table></div>}
    {!list.length && <p className="muted small">No device files yet.</p>}
    <form className="noprint" onSubmit={save} style={{ marginTop: 10 }}>
      <div className="grid">
        <Field label="Files from the device"><input type="file" multiple onChange={(e) => setFiles([...e.target.files])} /></Field>
        <Field label="Description (optional)"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Full flash backup before repair" /></Field>
      </div>
      {files.length > 0 && <p className="small">{files.length} file(s), {(files.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(1)} MB</p>}
      <button className="btn" disabled={busy || !files.length}>{busy ? 'Uploading…' : 'Upload device files'}</button>
    </form>
  </div>);
}

function Tags({ j, act }) {
  return (<div className="card"><div className="row between"><h2>🏷️ Tags</h2>
    <button className="btn sm ghost" onClick={() => { const l = prompt('What is the new tag for? (e.g. Spare key, ECU, Headlight)'); if (l) act(() => write('POST', `/jobs/${j.id}/tags`, { label: l })); }}>+ Tag</button></div>
    <table><tbody>{j.tags.map((t) => <tr key={t.code}><td><b>{t.label}</b></td><td><code>{t.code}</code></td><td>{t.location || <span className="muted">no location</span>}</td>
      <td><button className="btn sm ghost" onClick={() => { const l = prompt(`Where is "${t.label}" kept now?`, t.location || ''); if (l != null) act(() => write('PATCH', `/tags/${t.code}`, { location: l })); }}>Move</button></td></tr>)}</tbody></table>
  </div>);
}

function Pay({ j, act, owner, canPay }) {
  const [p, setP] = useState({ amount: '', method: 'cash', reference: '' }); const [rel, setRel] = useState({ code: '', released_to: j.customer_name, allow_unpaid: false });
  return (<div className="card" id="pay"><h2>💳 Payment & hand-over to the customer</h2>
    <p>Total {money(j.total)} · Paid {money(j.paid)} · <b style={{ color: j.balance > 0 ? 'var(--red)' : 'var(--green)' }}>Balance {money(j.balance)}</b></p>
    {j.payments.map((x) => <div key={x.id} className="small"><b>{x.receipt_no || '—'}</b> · {when(x.created_at)} · <b>{money(x.amount)}</b> by {x.method}{x.reference && ` (bank/POS ref ${x.reference})`} · {x.user_name}</div>)}
    {j.status !== 'released' && j.status !== 'cancelled' && <>
      {canPay && <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/payments`, { id: uuid(), ...p, amount: Number(p.amount) }), 'Payment recorded.').then(() => setP({ ...p, amount: '', reference: '' })); }}>
        <input value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} type="number" min="1" step="any" placeholder={`Amount (balance ${money(j.balance)})`} required style={{ flex: 1, minWidth: 150 }} />
        <select value={p.method} onChange={(e) => setP({ ...p, method: e.target.value })} style={{ width: 120 }}><option value="cash">Cash</option><option value="transfer">Transfer</option><option value="pos">POS</option><option value="other">Other</option></select>
        <input value={p.reference} onChange={(e) => setP({ ...p, reference: e.target.value })} placeholder={p.method === 'cash' ? `Ref ${j.number}-P${j.payments.length + 1}` : 'Bank / POS ref (optional)'} style={{ width: 190 }} />
        <button className="btn">Record payment</button></form>}
      {canPay && j.paid > 0 && <Link className="btn sm green" style={{ marginTop: 8 }} to={`/print/${j.id}/receipt`}>🧾 Print receipt</Link>}
      {j.status === 'ready' && <form style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 12 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/release`, rel), 'Released. Tags marked as with the customer.'); }}>
        <h3>Hand {j.kind === 'device' ? 'the device' : 'the car'} to the customer</h3>
        <p className="small muted">Ask for the 6-digit code on the customer's slip{j.release_code ? '' : ''}.</p>
        <div className="row"><input value={rel.code} onChange={(e) => setRel({ ...rel, code: e.target.value })} placeholder="Release code" inputMode="numeric" required style={{ width: 150 }} />
          <input value={rel.released_to} onChange={(e) => setRel({ ...rel, released_to: e.target.value })} placeholder="Collected by" style={{ flex: 1 }} />
          {owner && j.balance > 0 && <label className="row" style={{ margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={rel.allow_unpaid} onChange={(e) => setRel({ ...rel, allow_unpaid: e.target.checked })} /> Release with balance unpaid</label>}
          <button className="btn green">Release</button></div></form>}
      {j.status === 'ready' && j.balance > 0.009 && !owner && <p className="small muted">The balance must be paid before release.</p>}
    </>}
    {j.status === 'released' && <p className="ok">Released {when(j.released_at)} to {j.released_to}.</p>}
  </div>);
}

function Timeline({ j, act, owner }) {
  const [n, setN] = useState('');
  return (<div className="card"><h2>{owner ? 'History' : 'Notes'}</h2>
    <form className="row noprint" style={{ marginBottom: 10 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/notes`, { note: n })).then(() => setN('')); }}>
      <input value={n} onChange={(e) => setN(e.target.value)} placeholder="Add a note…" required style={{ flex: 1 }} /><button className="btn sm">Add</button></form>
    <div className="timeline">{[...j.events].reverse().map((e) => <div key={e.id}><b>{e.type.replace(/_/g, ' ')}</b> {e.note && `— ${e.note}`}<div className="small muted">{when(e.created_at)} · {e.user_name || ''}</div></div>)}</div>
  </div>);
}

/** Where the car / device is now, who signed for it, and handing it on. */
function Custody({ j, staff, act, u }) {
  const [to, setTo] = useState(''); const [person, setPerson] = useState(''); const [note, setNote] = useState('');
  const mine = u.role === 'owner' || j.custody_user_id === u.id || { receptionist: 'reception', storekeeper: 'store', technician: 'workshop' }[u.role] === j.custody;
  const closed = ['released', 'cancelled'].includes(j.status);
  const pending = (j.handovers || []).find((h) => h.status === 'pending');
  const places = ['reception', 'store', 'workshop'].filter((p) => p !== j.custody);
  const people = staff.filter((s) => s.active && s.role === { workshop: 'technician', store: 'storekeeper', reception: 'receptionist' }[to]);
  const suggest = j.wait_take ? (j.custody === 'workshop' ? 'reception' : 'workshop') // wait & take: reception ⇄ technician, no store
    : j.custody === 'reception' ? 'store' : j.custody === 'workshop' ? 'store' : j.status === 'ready' ? 'reception' : 'workshop';
  const send = (p) => act(() => write('POST', `/jobs/${j.id}/handover`, { to_place: p, to_user_id: person || null, note }), `Sent to ${PLACE_NAME[p]}. It moves when they accept it.`).then(() => { setTo(''); setPerson(''); setNote(''); });
  return (<div className="card"><h2>📍 Where is it now?</h2>
    <p><span className="place">{PLACE_NAME[j.custody] || j.custody}</span> {j.custody_user_name && <span className="muted">signed for by <b>{j.custody_user_name}</b></span>}
      {pending && <span className="pill" style={{ marginLeft: 8 }}>being handed to {PLACE_NAME[pending.to_place]}{pending.to_name ? ` (${pending.to_name})` : ''}</span>}</p>
    {!closed && mine && <div className="row noprint">
      {places.map((p) => <button key={p} className={`btn sm ${p === suggest ? '' : 'ghost'}`} onClick={() => setTo(to === p ? '' : p)}>Hand to {PLACE_NAME[p] === 'Store' ? 'store manager' : PLACE_NAME[p] === 'Workshop' ? 'technician' : 'reception'}</button>)}
    </div>}
    {to && <div className="row" style={{ marginTop: 8 }}>
      <select value={person} onChange={(e) => setPerson(e.target.value)} style={{ width: 200 }}><option value="">Anyone at {PLACE_NAME[to]}</option>{people.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (e.g. keys in drawer 3)" style={{ flex: 1 }} />
      <button className="btn" onClick={() => send(to)}>Send</button></div>}
    {(j.handovers || []).filter((h) => h.status === 'accepted').length > 0 && <div className="small muted" style={{ marginTop: 8 }}>
      {(j.handovers || []).filter((h) => h.status === 'accepted').map((h) => <div key={h.id}>{when(h.accepted_at)} · {PLACE_NAME[h.from_place] || h.from_place} ({h.from_name}) → {PLACE_NAME[h.to_place]} ({h.accepted_name})</div>)}</div>}
  </div>);
}

/** Send the job card / invoice to the customer: WhatsApp, email or print. */
function Share({ j, act }) {
  const [busy, setBusy] = useState(false);
  const phone = String(j.customer_phone || '').replace(/\D/g, '').replace(/^0/, '234');
  const ready = j.status === 'ready' || j.status === 'released';
  const lines = [
    `*DiiL Autos* · Job ${j.number}`, vehicleName(j) + (j.plate ? ` (${j.plate})` : ''),
    j.complaint && `Complaint: ${j.complaint}`,
    j.release_code && !ready && `Release code: *${j.release_code}* (keep it to collect)`,
    ...(j.items.length ? ['', ...j.items.map((i) => `• ${i.description} × ${i.qty}: ${money(i.qty * i.unit_price)}`), ...(j.discount > 0 ? [`Discount ${j.discount_pct}%: -${money(j.discount)}`] : []), `Total: ${money(j.total)} · Paid: ${money(j.paid)} · *Balance: ${money(j.balance)}*`] : []),
    j.status === 'ready' && '✅ Ready for pickup.', j.status === 'released' && 'Thank you for choosing DiiL Autos.',
  ].filter((x) => x !== false && x != null).join('\n');
  const email = async (what) => { setBusy(true); await act(() => post(`/jobs/${j.id}/email`, { what }), `Emailed to ${j.customer_email}.`); setBusy(false); };
  const [open, setOpen] = useState(false);
  return (<span style={{ position: 'relative' }}>
    <button type="button" className="btn sm green" onClick={() => setOpen(!open)}>📤 Share with customer ▾</button>
    {open && <div className="card noprint" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, width: 'min(320px, 90vw)', boxShadow: '0 12px 30px rgba(0,0,0,.18)', margin: 0 }}>
    <div style={{ display: 'grid', gap: 8 }}>
      <a className="btn green" href={`https://wa.me/${phone}?text=${encodeURIComponent(lines)}`} target="_blank" rel="noreferrer">WhatsApp {ready ? 'invoice' : 'job card'}</a>
      <button className="btn" disabled={busy || !j.customer_email_verified} onClick={() => email(ready ? 'invoice' : 'card')}>✉ Email {ready ? 'invoice' : 'job card'}</button>
      {j.items.length > 0 && !ready && <button className="btn ghost" disabled={busy || !j.customer_email_verified} onClick={() => email('quote')}>✉ Email quote</button>}
      <Link className="btn ghost" to={`/print/${j.id}/${ready ? 'invoice' : 'slip'}`}>🖨 Print</Link>
    </div>
    {!j.customer_email_verified && <p className="small muted" style={{ margin: '8px 0 0' }}>Email works once the customer’s email is confirmed (on the customer’s page).</p>}
    </div>}
  </span>);
}


/** Cashier: check the customer's printed job card against the system: scan its QR, compare the details. */
function VerifyCard({ j }) {
  const [scan, setScan] = useState(false); const [res, setRes] = useState(null);
  const check = (code) => { setScan(false); const m = String(code).toUpperCase().match(/DA-\d{6}/); setRes(m && m[0] === j.number ? 'ok' : `bad:${m ? m[0] : code}`); };
  return (<div className="card noprint"><h2>🔍 Check the customer’s job card</h2>
    <p className="small muted">Scan the QR on the printed job card, then compare it with these details and the bill below.</p>
    <div className="grid small" style={{ marginBottom: 8 }}>
      <div><b>Job</b><br />{j.number}</div><div><b>Customer</b><br />{j.customer_name} · {j.customer_phone}</div>
      <div><b>{j.kind === 'device' ? 'Device' : 'Vehicle'}</b><br />{vehicleName(j)} {j.plate}</div><div><b>Checked in</b><br />{when(j.created_at)}</div>
      <div><b>Bill</b><br />Total {money(j.total)} · Paid {money(j.paid)} · <b>Balance {money(j.balance)}</b></div>
    </div>
    {res === 'ok' && <div className="ok">✅ The job card matches {j.number}.</div>}
    {res?.startsWith('bad:') && <div className="err">❌ This job card is for {res.slice(4)}, not {j.number}. Do not take payment or release.</div>}
    {scan ? <><QrScanner onCode={check} /><button className="btn ghost sm" style={{ marginTop: 8 }} onClick={() => setScan(false)}>Stop camera</button></>
      : <button className="btn" onClick={() => { setRes(null); setScan(true); }}>📷 Scan job card QR</button>}
  </div>);
}

/** Technician / store: put the items and labour on the quote (no prices: the owner prices them, reception sends the quote). */
function Lines({ j, act, closed, canAdd, tech }) {
  return (<div className="card"><h2>🧰 Quote items</h2>
    <p className="small muted">Pick the labour and parts this job needs from the store list. Prices come from the store list; reception sends the quote to the customer.</p>
    {j.items.length > 0 && <table><tbody>{j.items.map((i) => <tr key={i.id}><td>{i.description} <span className="muted small">{i.kind}</span></td><td>× {i.qty}</td>
      <td className="small">{i.priced ? '✅ priced' : <span style={{ color: 'var(--red)' }}>no price yet</span>}</td></tr>)}</tbody></table>}
    {(j.stock_used || []).length > 0 && <p className="small muted">Parts reserved: {j.stock_used.length} (taken out of stock when the job is paid).</p>}
    {j.approved_at && <p className="ok">✅ Customer approved {when(j.approved_at)} ({j.approved_by}). Start work.</p>}
    {canAdd && !closed && <StorePick j={j} act={act} />}
    {tech && !closed && ['received', 'diagnosing'].includes(j.status) && j.items.length > 0 && <button className="btn green" style={{ marginTop: 10 }}
      onClick={() => act(() => post(`/jobs/${j.id}/quote-ready`, {}), 'Reception and the owner have been told.')}>📨 Quote items are ready</button>}
  </div>);
}

/** Reception or the owner approves the quote for the customer (at the counter, by phone, WhatsApp…), saying how. */
const HOW = ['in person at the counter', 'phone call', 'WhatsApp', 'SMS', 'email'];
function ApproveFor({ j, done }) {
  const [open, setOpen] = useState(false); const [how, setHow] = useState(HOW[0]); const [other, setOther] = useState(''); const [ok, setOk] = useState(false); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const unpriced = j.items.filter((i) => !(i.unit_price > 0)).length;
  if (!open) return <button className="btn green" onClick={() => setOpen(true)}>✔ Approve for the customer</button>;
  const save = async (e) => { e.preventDefault(); setErr(null); setBusy(true);
    try { await write('POST', `/jobs/${j.id}/status`, { status: 'approved', approved_by: `${how === 'other' ? other.trim() || 'other' : how}` }); setOpen(false); done('Approved for the customer. The technician has been told to start.'); } catch (x) { setErr(x); } finally { setBusy(false); } };
  return (<form className="card" style={{ width: '100%', margin: '8px 0' }} onSubmit={save}>
    <b>Approve the quote for {j.customer_name}</b>
    <p className="small muted">Use this when the customer agreed but didn’t press the approve link themselves. Your name is recorded with the approval.</p>
    <Err e={err} />
    {unpriced > 0 ? <div className="warn">{unpriced} line{unpriced > 1 ? 's have' : ' has'} no price yet: the owner sets the prices first.</div> : <>
      <Field label="How did the customer agree?"><select value={how} onChange={(e) => setHow(e.target.value)}>{HOW.map((h) => <option key={h}>{h}</option>)}<option value="other">other…</option></select></Field>
      {how === 'other' && <Field label="Say how"><input value={other} onChange={(e) => setOther(e.target.value)} required maxLength={100} /></Field>}
      <label className="row" style={{ margin: '6px 0' }}><input type="checkbox" style={{ width: 'auto' }} checked={ok} onChange={(e) => setOk(e.target.checked)} /> The customer agreed to the total of <b>{money(j.total)}</b>{j.discount > 0 ? ` (after ${j.discount_pct}% discount)` : ''}</label></>}
    <div className="row"><button className="btn green" disabled={busy || !ok || unpriced > 0}>✔ Approve</button><button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button></div>
  </form>);
}

/** Add a line from the store list only: labour (a priced service) or a part (reserved from stock). No typing in. */
function StorePick({ j, act, owner, prices }) {
  const { data } = useData(() => get('/stock'), []);
  const [f, setF] = useState({ item: '', qty: 1, price: '' });
  const list = data || []; const item = list.find((i) => i.id === f.item);
  const free = (i) => Math.round((i.qty - (i.reserved || 0)) * 1000) / 1000;
  const label = (i) => `${i.name}${i.part_number ? ` (${i.part_number})` : ''}${i.kind === 'labour' ? '' : ` · ${free(i)} ${i.unit} free`}${prices && i.price !== undefined ? ` · ${i.price > 0 ? money(i.price) : 'no price'}` : ''}`;
  const add = (e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/items`, { id: uuid(), item_id: f.item, qty: Number(f.qty), ...(owner && f.price !== '' ? { unit_price: Number(f.price) } : {}) }), item?.kind === 'labour' ? 'Labour added to the quote.' : 'Part reserved from the store and added to the quote.').then(() => setF({ item: '', qty: 1, price: '' })); };
  return (<form className="row" style={{ marginTop: 10 }} onSubmit={add}>
    <select value={f.item} onChange={(e) => setF({ ...f, item: e.target.value, price: '' })} required style={{ flex: 2, minWidth: 200 }}>
      <option value="">Choose labour or a part from the store list…</option>
      <optgroup label="Labour / services">{list.filter((i) => i.kind === 'labour').map((i) => <option key={i.id} value={i.id}>{label(i)}</option>)}</optgroup>
      <optgroup label="Parts / items">{list.filter((i) => i.kind !== 'labour' && free(i) > 0).map((i) => <option key={i.id} value={i.id}>{label(i)}</option>)}</optgroup>
    </select>
    <input type="number" min="0.01" step="any" max={item && item.kind !== 'labour' ? free(item) : undefined} value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} style={{ width: 80 }} />
    {owner && <input type="number" min="0" step="any" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} placeholder={item ? `Price ${item.price || 0}` : 'Price'} style={{ width: 120 }} />}
    <button className="btn">Add</button>
    {list.length === 0 && data && <span className="small muted">The store list is empty: the store manager adds parts and labour (with prices) in Store.</span>}
  </form>);
}
