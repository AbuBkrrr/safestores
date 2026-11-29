import { useState } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { get, write, upload, uuid, me, money, when, vehicleName, openFile } from '../api.js';
import { Chip, Err, Field, Photo, useData } from '../components/ui.jsx';

const NEXT = {
  received: [['diagnosing', 'Start diagnosis']],
  diagnosing: [['awaiting_approval', 'Send quote to customer']],
  awaiting_approval: [['approved', 'Customer approved'], ['cancelled', 'Customer declined']],
  approved: [['in_progress', 'Start work']],
  in_progress: [['quality_check', 'Work done → quality check']],
  quality_check: [['ready', 'Passed → ready for pickup'], ['in_progress', 'Back to work']],
  ready: [], released: [], cancelled: [],
};
const KIND_LABEL = { photo: 'Photo', ecu_original: 'ECU original read', ecu_modified: 'ECU written file', key_data: 'Key data', device_file: 'Device file', diagnostic: 'Diagnostic report', document: 'Document', other: 'Other' };

export default function Job() {
  const { id } = useParams(); const [sp] = useSearchParams();
  const u = me(); const tech = ['owner', 'technician'].includes(u.role); const money_ = ['owner', 'receptionist', 'cashier'].includes(u.role);
  const { data: j, error, reload } = useData(() => get(`/jobs/${id}`), [id]);
  const staff = useData(() => get('/users'), []);
  const [err, setErr] = useState(null); const [msg, setMsg] = useState(sp.get('new') ? 'Job card created. Print the tags and the customer slip below.' : null);
  const act = async (fn, okMsg) => { setErr(null); try { const r = await fn(); setMsg(r?.queued ? 'Saved on this device; it will be sent when the internet is back.' : okMsg || null); reload(); } catch (x) { setErr(x); } };

  if (error) return <Err e={error} />;
  if (!j) return <p className="muted">Loading…</p>;
  const closed = ['released', 'cancelled'].includes(j.status);
  const wa = String(j.customer_phone || '').replace(/\D/g, '').replace(/^0/, '234');

  return (<>
    {j._offline && <div className="warn">Offline: this is the last saved copy of this job.</div>}
    {msg && <div className="ok">{msg}</div>}<Err e={err} />
    <div className="card">
      <div className="row between"><h1 style={{ margin: 0 }}>{j.number} <Chip status={j.status} /></h1>
        <div className="row noprint">
          <Link className="btn sm ghost" to={`/print/${j.id}/labels`}>🏷️ Print tags</Link>
          <Link className="btn sm ghost" to={`/print/${j.id}/slip`}>🧾 Customer slip</Link>
          <Link className="btn sm ghost" to={`/print/${j.id}/invoice`}>Invoice</Link>
        </div></div>
      <div className="grid" style={{ marginTop: 10 }}>
        <div><b><Link to={`/vehicles/${j.vehicle_id}`}>{vehicleName(j)}</Link></b><div className="muted small">{[j.plate, j.vin && `VIN ${j.vin}`, j.color].filter(Boolean).join(' · ')}</div></div>
        <div><b><Link to={`/customers/${j.customer_id}`}>{j.customer_name}</Link></b><div className="small">{j.customer_phone} {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div></div>
        <div className="small">In: {when(j.created_at)}<br />Promised: {when(j.promised_at)}{j.mileage && <><br />Mileage: {j.mileage} km · Fuel {j.fuel_level || '—'}</>}</div>
      </div>
      {j.complaint && <p><b>Complaint:</b> {j.complaint}</p>}
      {(j.items_left || j.damage_notes) && <p className="small">{j.items_left && <>Items in car: {j.items_left}. </>}{j.damage_notes && <>Damage on arrival: {j.damage_notes}</>}</p>}
      {!closed && <div className="row noprint">{(NEXT[j.status] || []).map(([s, t]) => <button key={s} className={`btn ${s === 'cancelled' ? 'red' : ''}`}
        onClick={() => act(() => write('POST', `/jobs/${j.id}/status`, { status: s, ...(s === 'approved' ? { approved_by: prompt('How did the customer approve? (in person, phone call, WhatsApp…)', 'phone call') || 'in person' } : {}) }))}>{t}</button>)}
        {j.status !== 'cancelled' && ['owner', 'receptionist'].includes(u.role) && j.status !== 'awaiting_approval' && <button className="btn ghost" style={{ color: "var(--red)", borderColor: "var(--red)" }}
          onClick={() => confirm('Cancel this job?') && act(() => write('POST', `/jobs/${j.id}/status`, { status: 'cancelled', note: prompt('Why?') || '' }))}>Cancel job</button>}</div>}
    </div>

    <div className="grid">
      <Assign j={j} staff={staff.data || []} act={act} />
      <div className="card"><h2>Diagnosis</h2><Diagnosis j={j} act={act} disabled={!tech} /></div>
    </div>

    <Quote j={j} act={act} canEdit={!closed} canDelete={money_} />
    {(tech || j.ecu.length > 0) && <Ecu j={j} act={act} tech={tech} />}
    {(tech || j.keys.length > 0) && <Keys j={j} act={act} tech={tech} />}
    <DeviceFiles j={j} act={act} tech={tech} />
    <Files j={j} act={act} tech={tech} />
    <Tags j={j} act={act} />
    {money_ && <Pay j={j} act={act} owner={u.role === 'owner'} />}
    <Timeline j={j} act={act} />
  </>);
}

function Assign({ j, staff, act }) {
  const [bay, setBay] = useState(j.bay || '');
  return (<div className="card"><h2>Who & where</h2>
    <Field label="Technician"><select value={j.technician_id || ''} onChange={(e) => act(() => write('PATCH', `/jobs/${j.id}`, { technician_id: e.target.value || null }))}>
      <option value="">— not assigned —</option>{staff.filter((s) => s.active && ['technician', 'owner'].includes(s.role)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
    <Field label="Kept at (bay / shelf)"><div className="row"><input value={bay} onChange={(e) => setBay(e.target.value)} style={{ flex: 1 }} />
      <button className="btn sm" onClick={() => act(() => write('PATCH', `/jobs/${j.id}`, { bay }), 'Location saved')}>Save</button></div></Field>
  </div>);
}

function Diagnosis({ j, act, disabled }) {
  const [d, setD] = useState(j.diagnosis || '');
  return (<><textarea value={d} onChange={(e) => setD(e.target.value)} disabled={disabled} placeholder="Fault codes, findings, what needs doing…" style={{ minHeight: 110 }} />
    {!disabled && <button className="btn sm" style={{ marginTop: 6 }} onClick={() => act(() => write('PATCH', `/jobs/${j.id}`, { diagnosis: d }), 'Diagnosis saved')}>Save diagnosis</button>}</>);
}

function Quote({ j, act, canEdit, canDelete }) {
  const [f, setF] = useState({ kind: 'labour', description: '', qty: 1, unit_price: '' });
  const add = (e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/items`, { id: uuid(), ...f, qty: Number(f.qty), unit_price: Number(f.unit_price) })).then(() => setF({ ...f, description: '', qty: 1, unit_price: '' })); };
  return (<div className="card"><h2>Quote / bill</h2>
    <div className="scroll"><table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Amount</th><th /></tr></thead><tbody>
      {j.items.map((i) => <tr key={i.id}><td>{i.description} <span className="muted small">{i.kind}</span></td><td>{i.qty}</td><td>{money(i.unit_price)}</td><td>{money(i.qty * i.unit_price)}</td>
        <td>{canDelete && canEdit && <button className="btn sm ghost" onClick={() => act(() => write('DELETE', `/items/${i.id}`))}>✕</button>}</td></tr>)}
      <tr><td colSpan={3}><b>Total</b></td><td><b>{money(j.total)}</b></td><td /></tr>
      <tr><td colSpan={3}>Paid</td><td>{money(j.paid)}</td><td /></tr>
      <tr><td colSpan={3}><b>Balance</b></td><td><b style={{ color: j.balance > 0 ? 'var(--red)' : 'var(--green)' }}>{money(j.balance)}</b></td><td /></tr>
    </tbody></table></div>
    {canEdit && <form className="row" style={{ marginTop: 10 }} onSubmit={add}>
      <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} style={{ width: 110 }}><option value="labour">Labour</option><option value="part">Part</option><option value="other">Other</option></select>
      <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. ECU reprogramming, smart key" required style={{ flex: 2, minWidth: 160 }} />
      <input value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value })} type="number" min="0.01" step="any" style={{ width: 70 }} />
      <input value={f.unit_price} onChange={(e) => setF({ ...f, unit_price: e.target.value })} type="number" min="0" step="any" placeholder="Price" required style={{ width: 120 }} />
      <button className="btn">Add</button></form>}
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
      <input type="file" multiple accept={kind === 'photo' ? 'image/*' : undefined} capture={kind === 'photo' ? 'environment' : undefined} onChange={add} style={{ flex: 1 }} />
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

function Pay({ j, act, owner }) {
  const [p, setP] = useState({ amount: '', method: 'cash', reference: '' }); const [rel, setRel] = useState({ code: '', released_to: j.customer_name, allow_unpaid: false });
  return (<div className="card"><h2>💳 Payment & release</h2>
    {j.payments.map((x) => <div key={x.id} className="small">{when(x.created_at)} · <b>{money(x.amount)}</b> by {x.method}{x.reference && ` (${x.reference})`} · {x.user_name}</div>)}
    {j.status !== 'released' && j.status !== 'cancelled' && <>
      <form className="row" style={{ marginTop: 8 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/payments`, { id: uuid(), ...p, amount: Number(p.amount) }), 'Payment recorded.').then(() => setP({ ...p, amount: '', reference: '' })); }}>
        <input value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} type="number" min="1" step="any" placeholder={`Amount (balance ${money(j.balance)})`} required style={{ flex: 1, minWidth: 150 }} />
        <select value={p.method} onChange={(e) => setP({ ...p, method: e.target.value })} style={{ width: 120 }}><option value="cash">Cash</option><option value="transfer">Transfer</option><option value="pos">POS</option><option value="other">Other</option></select>
        <input value={p.reference} onChange={(e) => setP({ ...p, reference: e.target.value })} placeholder="Reference" style={{ width: 140 }} />
        <button className="btn">Record payment</button></form>
      {j.status === 'ready' && <form style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 12 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/release`, rel), 'Released. Tags marked as with the customer.'); }}>
        <h3>Release {j.kind === 'device' ? 'the device' : 'the car'}</h3>
        <p className="small muted">Ask for the 6-digit code on the customer's slip{j.release_code ? '' : ''}.</p>
        <div className="row"><input value={rel.code} onChange={(e) => setRel({ ...rel, code: e.target.value })} placeholder="Release code" inputMode="numeric" required style={{ width: 150 }} />
          <input value={rel.released_to} onChange={(e) => setRel({ ...rel, released_to: e.target.value })} placeholder="Collected by" style={{ flex: 1 }} />
          {owner && j.balance > 0 && <label className="row" style={{ margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={rel.allow_unpaid} onChange={(e) => setRel({ ...rel, allow_unpaid: e.target.checked })} /> Release with balance unpaid</label>}
          <button className="btn green">Release</button></div></form>}
    </>}
    {j.status === 'released' && <p className="ok">Released {when(j.released_at)} to {j.released_to}.</p>}
  </div>);
}

function Timeline({ j, act }) {
  const [n, setN] = useState('');
  return (<div className="card"><h2>History</h2>
    <form className="row noprint" style={{ marginBottom: 10 }} onSubmit={(e) => { e.preventDefault(); act(() => write('POST', `/jobs/${j.id}/notes`, { note: n })).then(() => setN('')); }}>
      <input value={n} onChange={(e) => setN(e.target.value)} placeholder="Add a note…" required style={{ flex: 1 }} /><button className="btn sm">Add</button></form>
    <div className="timeline">{[...j.events].reverse().map((e) => <div key={e.id}><b>{e.type.replace(/_/g, ' ')}</b> {e.note && `— ${e.note}`}<div className="small muted">{when(e.created_at)} · {e.user_name || ''}</div></div>)}</div>
  </div>);
}
