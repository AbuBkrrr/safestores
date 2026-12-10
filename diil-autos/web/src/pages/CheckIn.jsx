import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { get, write, upload, uuid, vehicleName } from '../api.js';
import { Err, Field, SignaturePad, CameraButton, EmailConfirm } from '../components/ui.jsx';

const TAGS = ['Car key', 'Spare key', 'ECU / brainbox', 'Key fob', 'Other part'];

/** Reception: customer → car or device → condition and complaint → signature → job card + tags. */
export default function CheckIn() {
  const nav = useNavigate();
  const [q, setQ] = useState(''); const [found, setFound] = useState(null);
  const [cust, setCust] = useState({ id: uuid(), name: '', phone: '', email: '', address: '' });
  const [existingVehicles, setExistingVehicles] = useState([]);
  const [veh, setVeh] = useState({ id: uuid(), kind: 'car', make: '', model: '', year: '', color: '', vin: '', plate: '', device_type: '', serial_number: '' });
  const [job, setJob] = useState({ complaint: '', mileage: '', fuel_level: '', items_left: '', damage_notes: '', bay: '', promised_at: '' });
  const [tags, setTags] = useState(['Car key']); const [tagText, setTagText] = useState('');
  const addTag = () => { const t = tagText.trim().replace(/\s+/g, ' '); if (t && !tags.some((x) => x.toLowerCase() === t.toLowerCase()) && tags.length < 10) setTags([...tags, t]); setTagText(''); }; const [photos, setPhotos] = useState([]); const [sig, setSig] = useState(null);
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [done, setDone] = useState(null);
  const [opt, setOpt] = useState({ send_to_store: true, send_email: true, wait_take: false });
  // Opened from a returning customer (reception's customer search): customer, and the car if chosen, filled in.
  const [sp] = useSearchParams();
  useEffect(() => {
    const cid = sp.get('customer'); if (!cid) return;
    get(`/customers/${cid}`).then((full) => {
      setCust((x) => ({ ...x, id: full.id, name: full.name || '', phone: full.phone || '', email: full.email || '', email_verified: !!full.email_verified, address: full.address || '' }));
      setExistingVehicles(full.vehicles || []);
      const v = (full.vehicles || []).find((x) => x.id === sp.get('vehicle')); if (v) setVeh((x) => ({ ...x, ...v }));
    }).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const search = async (e) => {
    e.preventDefault(); setErr(null);
    try { setFound(await get(`/search?q=${encodeURIComponent(q)}`)); } catch (x) { setErr(x); }
  };
  const pickCustomer = async (c) => {
    setCust({ ...cust, ...c }); setFound(null);
    try { const full = await get(`/customers/${c.id}`); setCust((x) => ({ ...x, email: full.email || '', email_verified: !!full.email_verified, address: full.address || '' })); setExistingVehicles(full.vehicles || []); } catch { setExistingVehicles([]); }
  };
  const pickVehicle = (v) => setVeh({ ...veh, ...v });
  const sv = (k) => (e) => setVeh({ ...veh, [k]: e.target.value });
  const sj = (k) => (e) => setJob({ ...job, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    if (!cust.name.trim()) return setErr(new Error('Customer name is needed'));
    if (veh.kind === 'car' && !veh.plate && !veh.vin && !veh.make) return setErr(new Error('Add the plate number, VIN or at least the make'));
    setBusy(true);
    const id = uuid();
    try {
      const res = await write('POST', '/jobs', { id, customer: cust, vehicle: veh, ...job, promised_at: job.promised_at ? new Date(job.promised_at).toISOString() : null, signature: sig, tags, ...opt });
      for (const p of photos) await upload({ id: uuid(), vehicle_id: veh.id, job_id: id, kind: 'photo', label: 'Check-in photo' }, p);
      if (res.queued) setDone({ offline: true });
      else nav(`/jobs/${id}?new=1`);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };

  if (done) return (<div className="card"><h1>Saved on this device ✔</h1>
    <div className="warn">No internet right now. The check-in and its photos are saved here and will be sent automatically when the connection is back. The job number and printed tags will be ready then (find it under Jobs).</div>
    <button className="btn" onClick={() => window.location.reload()}>Check in another</button></div>);

  return (<form onSubmit={submit}>
    <h1>Check in a car or device</h1><Err e={err} />
    <div className="card">
      <h2>1. Customer</h2>
      <div className="row" style={{ marginBottom: 10 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Returning customer? Phone, name, plate or VIN" style={{ flex: 1, minWidth: 200 }} />
        <button type="button" className="btn ghost" onClick={search}>Find</button>
      </div>
      {found && (<div className="list" style={{ marginBottom: 10 }}>
        {found.customers.map((c) => <a key={c.id} href="#" className="item" onClick={(e) => { e.preventDefault(); pickCustomer(c); }}><span>👤 {c.name}</span><span className="muted">{c.phone}</span></a>)}
        {found.vehicles.map((v) => <a key={v.id} href="#" className="item" onClick={async (e) => { e.preventDefault(); const full = await get(`/vehicles/${v.id}`); await pickCustomer({ id: full.customer_id, name: full.customer_name, phone: full.customer_phone }); pickVehicle(full); }}>
          <span>🚗 {vehicleName(v)} {v.plate}</span><span className="muted">{v.customer_name}</span></a>)}
        {!found.customers.length && !found.vehicles.length && <p className="muted">Nobody found: fill in a new customer below.</p>}
      </div>)}
      <div className="grid">
        <Field label="Name *"><input value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} required /></Field>
        <Field label="Phone / WhatsApp"><input value={cust.phone || ''} onChange={(e) => setCust({ ...cust, phone: e.target.value })} inputMode="tel" /></Field>
        <EmailConfirm label="Email (for the job card, quote and invoice)" email={cust.email} verified={cust.email_verified}
          onEmail={(v) => setCust({ ...cust, email: v, email_verified: false, email_token: undefined })}
          onVerified={(t, em) => setCust({ ...cust, email: em, email_verified: true, email_token: t })} />
        <Field label="Address"><input value={cust.address || ''} onChange={(e) => setCust({ ...cust, address: e.target.value })} /></Field>
      </div>
    </div>

    <div className="card">
      <h2>2. What was brought in</h2>
      {existingVehicles.length > 0 && <div className="row" style={{ marginBottom: 10 }}>{existingVehicles.map((v) => <button type="button" key={v.id} className={`btn sm ${veh.id === v.id ? '' : 'ghost'}`} onClick={() => pickVehicle(v)}>{vehicleName(v)} {v.plate}</button>)}
        <button type="button" className="btn sm ghost" onClick={() => setVeh({ id: uuid(), kind: 'car', make: '', model: '', year: '', color: '', vin: '', plate: '', device_type: '', serial_number: '' })}>+ New</button></div>}
      <div className="tabs">{[['car', '🚗 A car'], ['device', '🔌 A device only (brainbox, key, cluster…)']].map(([k, t]) => <button type="button" key={k} className={veh.kind === k ? 'on' : ''} onClick={() => setVeh({ ...veh, kind: k })}>{t}</button>)}</div>
      <div className="grid">
        {veh.kind === 'device' && <><Field label="Device type"><input value={veh.device_type || ''} onChange={sv('device_type')} placeholder="ECU, smart key, cluster, airbag module…" /></Field>
          <Field label="Serial / part number"><input value={veh.serial_number || ''} onChange={sv('serial_number')} /></Field></>}
        <Field label={veh.kind === 'device' ? 'From car: make' : 'Make'}><input value={veh.make || ''} onChange={sv('make')} placeholder="Toyota" /></Field>
        <Field label="Model"><input value={veh.model || ''} onChange={sv('model')} placeholder="Camry" /></Field>
        <Field label="Year"><input value={veh.year || ''} onChange={sv('year')} inputMode="numeric" /></Field>
        {veh.kind === 'car' && <><Field label="Plate number"><input value={veh.plate || ''} onChange={sv('plate')} style={{ textTransform: 'uppercase' }} /></Field>
          <Field label="Colour"><input value={veh.color || ''} onChange={sv('color')} /></Field></>}
        <Field label="VIN / chassis number"><input value={veh.vin || ''} onChange={sv('vin')} style={{ textTransform: 'uppercase' }} /></Field>
      </div>
    </div>

    <div className="card">
      <h2>3. Condition & complaint</h2>
      <Field label="What is wrong (customer's own words)"><textarea value={job.complaint} onChange={sj('complaint')} /></Field>
      <div className="grid">
        {veh.kind === 'car' && <><Field label="Mileage (km)"><input value={job.mileage} onChange={sj('mileage')} inputMode="numeric" /></Field>
          <Field label="Fuel level"><select value={job.fuel_level} onChange={sj('fuel_level')}><option value="" />{['Empty', '1/4', '1/2', '3/4', 'Full'].map((x) => <option key={x}>{x}</option>)}</select></Field></>}
        <Field label="Keep it at (bay / shelf)"><input value={job.bay} onChange={sj('bay')} placeholder="Bay 2 · Shelf A3" /></Field>
        <Field label="Promised for"><input type="datetime-local" value={job.promised_at} onChange={sj('promised_at')} /></Field>
      </div>
      {veh.kind === 'car' && <Field label="Items left in the car"><input value={job.items_left} onChange={sj('items_left')} placeholder="Phone charger, documents…" /></Field>}
      <Field label="Existing scratches / damage"><textarea value={job.damage_notes} onChange={sj('damage_notes')} /></Field>
      <Field label="📷 Photos (condition on arrival)">
        <div className="row"><CameraButton label="📷 Open camera" onPhoto={(f) => setPhotos((x) => [...x, f])} />
          <input type="file" accept="image/*" multiple onChange={(e) => { setPhotos([...photos, ...e.target.files]); e.target.value = ''; }} style={{ flex: 1 }} /></div>
        <div className="photos" style={{ marginTop: 6 }}>{photos.map((p, i) => <img key={i} src={URL.createObjectURL(p)} alt="" title="Tap to remove" onClick={() => setPhotos(photos.filter((_, k) => k !== i))} />)}</div>
        {photos.length > 0 && <div className="small muted">{photos.length} photo(s) · tap one to remove it</div>}
      </Field>
    </div>

    <div className="card">
      <h2>4. Tags to print</h2>
      <p className="small muted">Each tag gets a QR code. Stick it on the item so it always finds its way back to this job.</p>
      <div className="row">{[...TAGS, ...tags.filter((t) => !TAGS.includes(t))].map((t) => <label key={t} className="row" style={{ fontWeight: 500, margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={tags.includes(t)} onChange={(e) => setTags(e.target.checked ? [...tags, t] : tags.filter((x) => x !== t))} /> {t}</label>)}</div>
      <div className="row" style={{ marginTop: 8 }}>
        <input value={tagText} maxLength={60} placeholder="Type another tag, e.g. Headlight, Radio, Phone charger" style={{ maxWidth: 360 }}
          onChange={(e) => setTagText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTag(); } }} />
        <button type="button" className="btn sm ghost" disabled={!tagText.trim()} onClick={addTag}>+ Add tag</button>
      </div>
      <h2 style={{ marginTop: 16 }}>5. Customer signature</h2>
      <p className="small muted">The customer agrees the details above are correct.</p>
      <SignaturePad onChange={setSig} />
      <h2 style={{ marginTop: 16 }}>6. After check-in</h2>
      {[['store', 'Leave it with us: hand it to the store manager now (they accept it on their screen)'], ['wait', '⏱ Wait & take: the customer waits; it goes straight to a technician and comes back to reception (no store)'], ['keep', 'Keep it at reception for now']].map(([k, label]) => (
        <label key={k} className="row" style={{ fontWeight: 500 }}><input type="radio" name="route" style={{ width: 'auto' }}
          checked={(opt.wait_take ? 'wait' : opt.send_to_store ? 'store' : 'keep') === k}
          onChange={() => setOpt({ ...opt, wait_take: k === 'wait', send_to_store: k === 'store' })} /> {label}</label>))}
      <label className="row" style={{ fontWeight: 500 }}><input type="checkbox" style={{ width: 'auto' }} checked={opt.send_email} disabled={!cust.email_verified} onChange={(e) => setOpt({ ...opt, send_email: e.target.checked })} />
        Email the job card to the customer {!cust.email_verified && <span className="muted small">(confirm their email above first)</span>}</label>
    </div>
    <button className="btn" disabled={busy} style={{ width: '100%', fontSize: 17, padding: 14 }}>{busy ? 'Saving…' : 'Check in & create job card'}</button>
  </form>);
}
