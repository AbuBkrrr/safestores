import { Fragment, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { get, write, upload, postForm, uuid, me, money, when, openUrl, vehicleName } from '../api.js';
const isOwner = () => ['owner', 'storekeeper'].includes(me()?.role); // the owner and the store manager set selling prices
const seesPrice = () => isOwner() || me()?.role === 'technician'; // technicians see them (never the buying price)
import { Link } from 'react-router-dom';
import { Chip } from '../components/ui.jsx';
import { CameraButton, Err, Field, useData } from '../components/ui.jsx';
import DocScanner from '../components/DocScanner.jsx';

/** Store: what is in stock, receiving deliveries with the supplier's invoice, and past deliveries. */
export default function Stock() {
  const [sp, setSp] = useSearchParams();
  const manage = ['owner', 'storekeeper'].includes(me()?.role);
  const tab = manage ? (sp.get('tab') || 'items') : 'items';
  return (<>
    <h1>{manage ? 'Store' : 'Parts in the store'}</h1>
    {manage && <div className="tabs">{[['items', '📦 Stock'], ['customer', '🚗 Customer items'], ['receive', '🧾 Receive stock'], ['deliveries', 'Deliveries'], ['history', '🕘 History']].map(([k, t]) =>
      <button key={k} className={tab === k ? 'on' : ''} onClick={() => setSp({ tab: k })}>{t}</button>)}</div>}
    {tab === 'items' && <Items manage={manage} />}
    {tab === 'receive' && <Receive onDone={() => setSp({ tab: 'deliveries' })} />}
    {tab === 'deliveries' && <Deliveries />}
    {tab === 'customer' && <CustomerItems />}
    {tab === 'history' && <StoreHistory />}
  </>);
}

function Items({ manage }) {
  const [q, setQ] = useState('');
  const { data, error, reload } = useData(() => get(`/stock?q=${encodeURIComponent(q)}`), [q]);
  const [edit, setEdit] = useState(null); const [err, setErr] = useState(null);
  const save = async (e) => {
    e.preventDefault(); setErr(null);
    try { if (edit.isNew) await write('POST', '/stock', { ...edit, id: uuid() }); else await write('PATCH', `/stock/${edit.id}`, edit); setEdit(null); reload(); } catch (x) { setErr(x); }
  };
  const s = (k) => (e) => setEdit({ ...edit, [k]: e.target.value });
  return (<>
    <div className="card">
      <div className="row"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, part number or barcode" style={{ flex: 1 }} />
        {manage && <button className="btn" onClick={() => setEdit({ isNew: true, kind: 'part', name: '', part_number: '', barcode: '', unit: 'pcs', cost: '', price: '', location: '', reorder_level: '' })}>+ New part</button>}
        {manage && <button className="btn ghost" onClick={() => setEdit({ isNew: true, kind: 'labour', name: '', unit: 'job', cost: '', price: '' })}>+ New labour / service</button>}</div>
      <p className="small muted" style={{ margin: '6px 0 0' }}>Everything that goes on a quote comes from this list: parts (counted stock) and labour / services. Add them here, or receive parts from a supplier invoice.</p>
      <Err e={error || err} />
      {edit && <form onSubmit={save} style={{ marginTop: 12, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        <div className="grid">
          <Field label="Type"><select value={edit.kind || 'part'} onChange={s('kind')}><option value="part">Part / product (counted stock)</option><option value="labour">Labour / service (no stock count)</option></select></Field>
          <Field label="Name *"><input value={edit.name} onChange={s('name')} required placeholder={edit.kind === 'labour' ? 'e.g. ECU programming, wiring repair' : 'e.g. Spark plug NGK BKR6E'} /></Field>
          {edit.kind !== 'labour' && <><Field label="Part number"><input value={edit.part_number || ''} onChange={s('part_number')} /></Field>
          <Field label="Barcode"><input value={edit.barcode || ''} onChange={s('barcode')} /></Field>
          <Field label="Unit"><input value={edit.unit || ''} onChange={s('unit')} list="units" /><datalist id="units">{['pcs', 'litre', 'set', 'box', 'metre', 'kg'].map((u) => <option key={u} value={u} />)}</datalist></Field>
          <Field label="Buying price"><input type="number" min="0" step="any" value={edit.cost} onChange={s('cost')} /></Field></>}
          {isOwner() && <Field label={edit.kind === 'labour' ? 'Price charged' : 'Selling price'}><input type="number" min="0" step="any" value={edit.price} onChange={s('price')} /></Field>}
          {edit.kind !== 'labour' && <><Field label="Shelf / location"><input value={edit.location || ''} onChange={s('location')} /></Field>
          <Field label="Warn when down to"><input type="number" min="0" step="any" value={edit.reorder_level ?? ''} onChange={s('reorder_level')} /></Field></>}
          {!edit.isNew && edit.kind !== 'labour' && <Field label="Quantity counted now"><input type="number" min="0" step="any" value={edit.qty} onChange={s('qty')} /></Field>}
        </div>
        <div className="row"><button className="btn">Save</button><button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
      </form>}
    </div>
    <div className="card scroll"><table><thead><tr><th>Item</th><th>Part no.</th><th>In stock</th>{((manage && isOwner()) || seesPrice() && !manage) && <th>Price</th>}<th>Location</th>{manage && <th />}</tr></thead><tbody>
      {(data || []).map((i) => <tr key={i.id}><td><b>{i.name}</b></td><td className="small">{i.part_number}</td>
        <td style={{ color: i.low ? 'var(--red)' : undefined, fontWeight: 700 }}>{i.kind === 'labour' ? <span className="muted small">labour / service</span> : <>{i.qty} {i.unit}</>}{i.low ? ' ⚠️' : ''}{i.reserved > 0 && <div className="small" style={{ color: 'var(--muted)', fontWeight: 500 }}>{i.reserved} reserved (unpaid) · {i.qty - i.reserved} free</div>}</td>{((manage && isOwner()) || seesPrice() && !manage) && <td>{i.price > 0 ? money(i.price) : <span className="muted small">not priced</span>}</td>}<td className="small">{i.location}</td>
        {manage && <td><button className="btn sm ghost" onClick={() => setEdit({ ...i })}>Edit / count</button></td>}</tr>)}
      {!(data || []).length && <tr><td colSpan={6} className="muted">No items yet.{manage ? ' Receive a delivery to add stock.' : ''}</td></tr>}
    </tbody></table></div>
  </>);
}

const blankLine = () => ({ key: uuid(), name: '', part_number: '', qty: '', unit_cost: '', price: '' });

/** A supplier delivery: photo of the invoice + the lines on it. */
function Receive({ onDone }) {
  const items = useData(() => get('/stock'), []);
  const [h, setH] = useState({ supplier: '', invoice_no: '', invoice_date: new Date().toISOString().slice(0, 10), note: '' });
  const [lines, setLines] = useState([blankLine()]); const [file, setFile] = useState(null);
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(null);
  const [reading, setReading] = useState(false); const [text, setText] = useState('');
  // A photo first goes through the page finder (4 corners → flat page), then is read and its lines filled in below.
  const [raw, setRaw] = useState(null);
  const pick = (f) => { if (f && f.type.startsWith('image/')) setRaw(f); else read(f); };
  const read = async (f) => {
    setFile(f); setErr(null); setMsg(null);
    if (!f || !f.type.startsWith('image/')) return;
    setReading(true);
    try {
      const fd = new FormData(); fd.append('file', f, f.name || 'invoice.jpg');
      const r = await postForm('/stock/receipts/read', fd);
      setText(r.text || '');
      // The photo comes back cleaned into a scanner-like PDF: that clean copy is what gets filed with the delivery.
      if (r.pdf) { const bin = atob(r.pdf); const buf = new Uint8Array(bin.length); for (let n = 0; n < bin.length; n += 1) buf[n] = bin.charCodeAt(n); setFile(new File([buf], `${(r.invoice_no || 'invoice').replace(/[^\w-]/g, '_')}-clean.pdf`, { type: 'application/pdf' })); }
      setH((x) => ({ ...x, supplier: x.supplier || r.supplier || '', invoice_no: x.invoice_no || r.invoice_no || '', invoice_date: r.invoice_date || x.invoice_date }));
      if (r.lines.length) {
        setLines([...r.lines.map((l) => ({ ...blankLine(), ...l, qty: String(l.qty), unit_cost: String(l.unit_cost), price: l.price ? String(l.price) : '' })), blankLine()]);
        setMsg(`${r.pdf ? 'Cleaned the photo into a PDF and r' : 'R'}ead ${r.lines.length} item(s) from the invoice.${r.total ? (r.total_matches ? ` They add up to the invoice total (${money(r.total)}) ✅.` : ` ⚠ They don't add up to the invoice total (${money(r.total)}): check for a missed or misread line.`) : ''} Check them against the paper, then press “Receive into stock”.`);
      } else setMsg('The photo is saved, but no item lines could be read. Type them in below, or take a flatter, closer photo in good light.');
    } catch (x) { setErr(x); } finally { setReading(false); }
  };
  const setLine = (i, k, v) => {
    const next = [...lines]; next[i] = { ...next[i], [k]: v };
    if (k === 'name') { const known = (items.data || []).find((x) => x.name.toLowerCase() === v.toLowerCase()); if (known) Object.assign(next[i], { part_number: known.part_number || '', price: next[i].price || known.price || '' }); }
    if (i === next.length - 1 && next[i].name) next.push(blankLine());
    setLines(next);
  };
  const good = lines.filter((l) => l.name.trim() && Number(l.qty) > 0);
  const totalCost = good.reduce((a, l) => a + Number(l.qty) * Number(l.unit_cost || 0), 0);
  const submit = async (e) => {
    e.preventDefault(); setErr(null);
    if (!good.length) return setErr(new Error('Add at least one item with a quantity'));
    setBusy(true);
    try {
      const r = await upload({ id: uuid(), ...h, lines: JSON.stringify(good.map(({ key, ...l }) => l)) }, file, '/stock/receipts');
      setMsg(r.queued ? 'Saved on this device: it will be sent when the internet is back.' : `Received ${good.length} item line(s) into stock.`);
      setLines([blankLine()]); setFile(null); setH({ ...h, supplier: '', invoice_no: '', note: '' });
      if (!r.queued) setTimeout(onDone, 1200);
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (<form onSubmit={submit}>
    {msg && <div className="ok">{msg}</div>}<Err e={err} />
    <div className="card"><h2>1. Supplier invoice</h2>
      <div className="grid">
        <Field label="Supplier"><input value={h.supplier} onChange={(e) => setH({ ...h, supplier: e.target.value })} /></Field>
        <Field label="Invoice number"><input value={h.invoice_no} onChange={(e) => setH({ ...h, invoice_no: e.target.value })} /></Field>
        <Field label="Invoice date"><input type="date" value={h.invoice_date} onChange={(e) => setH({ ...h, invoice_date: e.target.value })} /></Field>
      </div>
      <Field label="Scan of the invoice">
        {raw && <DocScanner file={raw} onCancel={() => setRaw(null)} onDone={(page) => { setRaw(null); read(page); }} />}
        <div className="row"><CameraButton label="📷 Scan invoice with camera" multiple={false} onPhoto={pick} />
          <input type="file" accept="image/*,application/pdf" onChange={(e) => pick(e.target.files[0] || null)} style={{ flex: 1 }} /></div>
        {reading && <div className="warn" style={{ marginTop: 8 }}>⏳ Reading the invoice…</div>}
        {text && <details style={{ marginTop: 6 }}><summary className="small muted">Text read from the photo</summary><pre className="small" style={{ whiteSpace: 'pre-wrap' }}>{text}</pre></details>}
        {file && <div className="small" style={{ marginTop: 6 }}>✔ {file.name} ({(file.size / 1024).toFixed(0)} KB){file.type === 'application/pdf' && <> · <a href={URL.createObjectURL(file)} target="_blank" rel="noreferrer">open clean PDF</a></>}{file.type.startsWith('image/') && <img src={URL.createObjectURL(file)} alt="" style={{ display: 'block', maxHeight: 160, marginTop: 6, borderRadius: 8 }} />}</div>}
      </Field>
    </div>
    <div className="card scroll"><h2>2. Items on the invoice</h2>
      <datalist id="stock-names">{(items.data || []).map((i) => <option key={i.id} value={i.name} />)}</datalist>
      <table><thead><tr><th>Item</th><th>Part no.</th><th>Qty</th><th>Buying price (each)</th>{isOwner() && <th>Selling price</th>}</tr></thead><tbody>
        {lines.map((l, i) => <tr key={l.key}>
          <td><input value={l.name} onChange={(e) => setLine(i, 'name', e.target.value)} list="stock-names" placeholder="e.g. Brake pads" />{l.item_id && <span className="small muted">already in stock</span>}</td>
          <td><input value={l.part_number} onChange={(e) => setLine(i, 'part_number', e.target.value)} style={{ width: 110 }} /></td>
          <td><input type="number" min="0" step="any" value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} style={{ width: 80 }} /></td>
          <td><input type="number" min="0" step="any" value={l.unit_cost} onChange={(e) => setLine(i, 'unit_cost', e.target.value)} style={{ width: 120 }} /></td>
          {isOwner() && <td><input type="number" min="0" step="any" value={l.price} onChange={(e) => setLine(i, 'price', e.target.value)} style={{ width: 120 }} /></td>}</tr>)}
      </tbody></table>
      <p><b>Invoice total: {money(totalCost)}</b> · {good.length} line(s)</p>
      <Field label="Note"><input value={h.note} onChange={(e) => setH({ ...h, note: e.target.value })} /></Field>
      {lines.length > 1 && <button type="button" className="btn ghost sm" style={{ marginRight: 8 }} onClick={() => setLines([blankLine()])}>Clear lines</button>}
      <button className="btn" disabled={busy || reading}>{busy ? 'Saving…' : 'Receive into stock'}</button>
    </div>
  </form>);
}

function Deliveries() {
  const { data, error } = useData(() => get('/stock/receipts'), []);
  const [open, setOpen] = useState(null);
  const show = async (id) => { if (open?.id === id) return setOpen(null); try { setOpen(await get(`/stock/receipts/${id}`)); } catch (x) { alert(x.message); } };
  return (<div className="card scroll"><Err e={error} />
    <table><thead><tr><th>Date</th><th>Supplier</th><th>Invoice</th><th>Total</th><th>Lines</th><th>By</th><th /></tr></thead><tbody>
      {(data || []).map((s) => <Fragment key={s.id}>
        <tr><td className="small">{when(s.created_at)}</td><td>{s.supplier}</td><td>{s.invoice_no}</td><td>{money(s.total)}</td><td>{s.lines}</td><td className="small">{s.user_name}</td>
          <td className="row">{s.file_stored && <button className="btn sm ghost" onClick={() => openUrl(`/stock/receipts/${s.id}/file`).catch((x) => alert(x.message))}>🧾 Invoice</button>}
            <button className="btn sm ghost" onClick={() => show(s.id)}>{open?.id === s.id ? 'Hide' : 'Items'}</button></td></tr>
        {open?.id === s.id && <tr><td colSpan={7}>{open.lines.map((l) => <div key={l.id} className="small">{l.qty} {l.unit} × {l.name} {l.part_number && `(${l.part_number})`} @ {money(l.unit_cost)}</div>)}</td></tr>}
      </Fragment>)}
      {!(data || []).length && <tr><td colSpan={7} className="muted">No deliveries yet.</td></tr>}
    </tbody></table></div>);
}

/** Customers' cars and devices the store is holding (handed over by reception or the workshop), with their tags. */
function CustomerItems() {
  const { data, error } = useData(() => get('/store/customer-items'), []);
  return (<>
    <Err e={error} />
    {(data?.coming || []).length > 0 && <div className="card handover"><h2>On the way to the store</h2>
      {data.coming.map((h) => <div key={h.id} className="item"><span><Link to={`/jobs/${h.job_id}`}><b>{h.number}</b></Link> · {vehicleName(h)} {h.plate}</span>
        <span className="small muted">from {h.from_name} · {when(h.created_at)} · accept it on your Store home page</span></div>)}</div>}
    <div className="card scroll"><h2>🚗 In the store ({(data?.in_store || []).length})</h2>
      {(data?.in_store || []).length ? <table><thead><tr><th>Job</th><th>Car / device</th><th>Customer</th><th>Tags (keys, parts…)</th><th>Kept at</th><th>Since</th></tr></thead><tbody>
        {data.in_store.map((j) => <tr key={j.id}>
          <td><Link to={`/jobs/${j.id}`}><b>{j.number}</b></Link><div><Chip status={j.status} /></div></td>
          <td>{vehicleName(j)} {j.plate}{j.complaint && <div className="small muted">{j.complaint.slice(0, 60)}</div>}</td>
          <td className="small">{j.customer_name}</td>
          <td className="small">{j.tags.map((t) => <div key={t.code}>🏷 {t.label} <code>{t.code}</code>{t.location ? ` · ${t.location}` : ''}</div>)}</td>
          <td className="small">{j.bay || <span className="muted">—</span>}</td>
          <td className="small">{when(j.in_store_since)}<div className="muted">{j.held_by}</div></td></tr>)}
      </tbody></table> : <p className="muted">Nothing in the store right now.</p>}</div>
  </>);
}

const PLACE = { reception: 'Reception', store: 'Store', workshop: 'Workshop', customer: 'Customer' };
/** Everything that came into and went out of the store: when, what, from / to, who handed it and who received it. */
function StoreHistory() {
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ type: 'all', from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to: today });
  const { data, error } = useData(() => get(`/store/history?type=${f.type}&from=${f.from}&to=${f.to}`), [f.type, f.from, f.to]);
  const rows = data || [];
  return (<div className="card scroll">
    <div className="row" style={{ marginBottom: 10 }}>
      <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} style={{ width: 210 }}>
        <option value="all">Everything</option><option value="customer">Customer cars & devices</option><option value="stock">Parts & stock</option></select>
      <label className="row small" style={{ margin: 0 }}>From <input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} style={{ width: 160 }} /></label>
      <label className="row small" style={{ margin: 0 }}>To <input type="date" value={f.to} max={today} onChange={(e) => setF({ ...f, to: e.target.value })} style={{ width: 160 }} /></label>
      <span className="small muted">{rows.filter((r) => r.dir === 'in').length} in · {rows.filter((r) => r.dir === 'out').length} out</span>
    </div>
    <Err e={error} />
    <table><thead><tr><th>When</th><th /><th>What</th><th>From → To</th><th>Handed by</th><th>Received / taken by</th><th>Note</th></tr></thead><tbody>
      {rows.map((r, i) => <tr key={i}>
        <td className="small">{when(r.at)}</td>
        <td><span className="pill" style={r.dir === 'in' ? { background: '#dcfce7', color: '#14532d' } : { background: '#fee2e2', color: '#7f1d1d' }}>{r.dir === 'in' ? '⬇ IN' : '⬆ OUT'}</span></td>
        <td>{r.type === 'customer' ? '🚗 ' : '🔩 '}{r.what}{r.ref && <div className="small">{r.job_id ? <Link to={`/jobs/${r.job_id}`}>{r.ref}</Link> : r.ref}</div>}</td>
        <td className="small">{PLACE[r.from] || r.from} → {PLACE[r.to] || r.to}</td>
        <td>{r.given_by || <span className="muted">—</span>}</td>
        <td>{r.received_by || <span className="muted">—</span>}</td>
        <td className="small muted">{r.note}</td></tr>)}
      {!rows.length && <tr><td colSpan={7} className="muted">Nothing in or out in these dates.</td></tr>}
    </tbody></table>
  </div>);
}
