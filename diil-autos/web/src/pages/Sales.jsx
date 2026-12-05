import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { get, write, uuid, money, when, me } from '../api.js';
import { Err, Field, useData } from '../components/ui.jsx';

/** Reception: sell parts / items from the store straight to a customer and build an invoice. */
export default function Sales() {
  const stock = useData(() => get('/stock'), []);
  const list = useData(() => get('/sales'), []);
  const [cust, setCust] = useState({ id: null, name: '', phone: '', email: '' });
  const [q, setQ] = useState(''); const [found, setFound] = useState(null);
  const [lines, setLines] = useState([]); const [pick, setPick] = useState('');
  const [pay, setPay] = useState({ now: true, amount: '', method: 'cash', reference: '' });
  const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [done, setDone] = useState(null);
  const items = stock.data || [];
  const total = lines.reduce((a, l) => a + Number(l.qty || 0) * Number(l.unit_price || 0), 0);
  const add = (id) => { const it = items.find((x) => x.id === id); if (!it) return; setLines((ls) => (ls.some((l) => l.item_id === id) ? ls : [...ls, { item_id: id, name: it.name, max: it.kind === 'labour' ? undefined : it.qty - (it.reserved || 0), unit: it.unit, qty: 1, unit_price: it.price }])); setPick(''); };
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, n) => (n === i ? { ...l, [k]: v } : l)));
  const search = async (e) => { e.preventDefault(); try { setFound((await get(`/search?q=${encodeURIComponent(q)}`)).customers); } catch (x) { setErr(x); } };
  const submit = async () => {
    setErr(null);
    if (!lines.length) return setErr(new Error('Add at least one item'));
    setBusy(true);
    try {
      const body = { id: uuid(), customer: cust.id ? { id: cust.id } : cust, items: lines.map(({ item_id, qty, unit_price }) => ({ item_id, qty: Number(qty), unit_price: Number(unit_price) })) };
      if (pay.now) body.payment = { id: uuid(), amount: Number(pay.amount || total), method: pay.method, reference: pay.reference };
      const r = await write('POST', '/sales', body);
      if (r.queued) throw new Error('A counter sale needs the internet (it takes stock out at once).');
      setDone(r); setLines([]); setCust({ id: null, name: '', phone: '', email: '' }); setPay({ ...pay, amount: '', reference: '' }); stock.reload(); list.reload();
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (<>
    <h1>🛒 Counter sale</h1>
    {done && <div className="ok">Sale <b>{done.number}</b> saved: {money(done.total)}{done.balance > 0 ? `, ${money(done.balance)} still to pay` : ', paid in full'}.{' '}
      <Link to={`/sales/${done.id}`}>Open</Link> · <Link to={`/print-sale/${done.id}/invoice`}>Print invoice</Link>{done.paid > 0 && <> · <Link to={`/print-sale/${done.id}/receipt`}>Print receipt</Link></>}</div>}
    <Err e={err} />
    <div className="card"><h2>1. Customer</h2>
      {cust.id ? <p>👤 <b>{cust.name}</b> {cust.phone} <button className="btn sm ghost" onClick={() => setCust({ id: null, name: '', phone: '', email: '' })}>Change</button></p> : <>
        <form className="row" onSubmit={search} style={{ marginBottom: 8 }}><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Returning customer? Name or phone" style={{ flex: 1 }} /><button className="btn ghost">Find</button></form>
        {found && <div className="list" style={{ marginBottom: 8 }}>{found.map((c) => <a key={c.id} href="#" className="item" onClick={(e) => { e.preventDefault(); setCust({ id: c.id, name: c.name, phone: c.phone }); setFound(null); }}><span>👤 {c.name}</span><span className="muted">{c.phone}</span></a>)}
          {!found.length && <p className="muted">Nobody found: type a new customer below, or leave it as a walk-in.</p>}</div>}
        <div className="grid"><Field label="Name (or leave empty: walk-in)"><input value={cust.name} onChange={(e) => setCust({ ...cust, name: e.target.value })} /></Field>
          <Field label="Phone"><input value={cust.phone} onChange={(e) => setCust({ ...cust, phone: e.target.value })} inputMode="tel" /></Field>
          <Field label="Email"><input type="email" value={cust.email} onChange={(e) => setCust({ ...cust, email: e.target.value })} /></Field></div>
        <p className="small muted">With a name and a phone or email, the customer is saved and the sale goes into their history.</p></>}
    </div>
    <div className="card scroll"><h2>2. Items from the store</h2>
      <select value={pick} onChange={(e) => add(e.target.value)} style={{ maxWidth: 520 }}><option value="">+ Add an item…</option>
        {items.filter((i) => i.kind === 'labour' || i.qty - (i.reserved || 0) > 0).map((i) => <option key={i.id} value={i.id}>{i.name}{i.part_number ? ` (${i.part_number})` : ''} · {i.kind === 'labour' ? 'labour' : `${i.qty - (i.reserved || 0)} ${i.unit} free`} · {money(i.price)}</option>)}</select>
      {lines.length > 0 && <table style={{ marginTop: 10 }}><thead><tr><th>Item</th><th>Qty</th><th>Price each</th><th>Amount</th><th /></tr></thead><tbody>
        {lines.map((l, i) => <tr key={l.item_id}><td>{l.name}</td>
          <td><input type="number" min="0.01" step="any" max={l.max} value={l.qty} onChange={(e) => setLine(i, 'qty', e.target.value)} style={{ width: 80 }} /> {l.max !== undefined && <span className="small muted">of {l.max}</span>}</td>
          <td>{me()?.role === 'owner' ? <input type="number" min="0" step="any" value={l.unit_price} onChange={(e) => setLine(i, 'unit_price', e.target.value)} style={{ width: 120 }} /> : l.unit_price > 0 ? money(l.unit_price) : <span className="small" style={{ color: 'var(--red)' }}>no price yet (owner)</span>}</td>
          <td>{money(Number(l.qty) * Number(l.unit_price))}</td><td><button className="btn sm ghost" onClick={() => setLines(lines.filter((_, n) => n !== i))}>✕</button></td></tr>)}
        <tr><td colSpan={3}><b>Total</b></td><td><b>{money(total)}</b></td><td /></tr></tbody></table>}
    </div>
    <div className="card"><h2>3. Payment</h2>
      <p className="small muted">Items are reserved for this customer and leave the stock only when the sale is paid in full.</p>
      <label className="row" style={{ fontWeight: 500 }}><input type="radio" style={{ width: 'auto' }} checked={pay.now} onChange={() => setPay({ ...pay, now: true })} /> Customer pays now</label>
      <label className="row" style={{ fontWeight: 500 }}><input type="radio" style={{ width: 'auto' }} checked={!pay.now} onChange={() => setPay({ ...pay, now: false })} /> Invoice only: they pay later</label>
      {pay.now && <div className="row" style={{ marginTop: 8 }}>
        <input type="number" min="0" step="any" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} placeholder={`Amount (${money(total)})`} style={{ width: 180 }} />
        <select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })} style={{ width: 130 }}><option value="cash">Cash</option><option value="transfer">Transfer</option><option value="pos">POS</option><option value="other">Other</option></select>
        <input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Bank / POS ref (optional)" style={{ flex: 1 }} /></div>}
      <button className="btn" style={{ marginTop: 12, fontSize: 17, padding: '12px 20px' }} disabled={busy || !lines.length} onClick={submit}>{busy ? 'Saving…' : `Complete sale · ${money(total)}`}</button>
    </div>
    <div className="card list"><h2>Recent sales</h2>
      {(list.data || []).map((s) => <Link key={s.id} className="item" to={`/sales/${s.id}`}><span><b>{s.number}</b> · {s.customer || 'Walk-in'}</span>
        <span className="small">{money(s.total)} {s.balance > 0.009 ? <b style={{ color: 'var(--red)' }}>owes {money(s.balance)}</b> : <span className="muted">paid</span>} · {when(s.created_at)}</span></Link>)}
      {!(list.data || []).length && <p className="muted">No sales yet.</p>}</div>
  </>);
}

/** One sale: items, payments, take the rest, print. */
export function Sale() {
  const { id } = useParams();
  const { data: s, error, reload } = useData(() => get(`/sales/${id}`), [id]);
  const [p, setP] = useState({ amount: '', method: 'cash', reference: '' }); const [err, setErr] = useState(null);
  if (error) return <Err e={error} />;
  if (!s) return <p className="muted">Loading…</p>;
  const payNow = async (e) => { e.preventDefault(); setErr(null); try { await write('POST', `/sales/${s.id}/payments`, { id: uuid(), ...p, amount: Number(p.amount) }); setP({ ...p, amount: '', reference: '' }); reload(); } catch (x) { setErr(x); } };
  const phone = String(s.customer_phone || '').replace(/\D/g, '').replace(/^0/, '234');
  const text = [`*DiiL Autos* · Invoice ${s.number}`, ...s.items.map((i) => `• ${i.description} × ${i.qty}: ${money(i.qty * i.unit_price)}`), `Total: ${money(s.total)} · Paid: ${money(s.paid)} · *Balance: ${money(s.balance)}*`].join('\n');
  return (<div className="card"><div className="row between"><h1 style={{ margin: 0 }}>Sale {s.number}</h1>
    <div className="row"><Link className="btn sm ghost" to={`/print-sale/${s.id}/invoice`}>🖨 Invoice</Link>{s.paid > 0 && <Link className="btn sm ghost" to={`/print-sale/${s.id}/receipt`}>🧾 Receipt</Link>}
      {phone && <a className="btn sm green" href={`https://wa.me/${phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">WhatsApp</a>}</div></div>
    <p>{s.customer_id ? <Link to={`/customers/${s.customer_id}`}>{s.customer}</Link> : s.customer} · {when(s.created_at)} · by {s.user_name}</p>
    <table><tbody>{s.items.map((i) => <tr key={i.id}><td>{i.description}</td><td>{i.qty}</td><td>{money(i.unit_price)}</td><td>{money(i.qty * i.unit_price)}</td></tr>)}
      <tr><td colSpan={3}><b>Total</b></td><td><b>{money(s.total)}</b></td></tr><tr><td colSpan={3}>Paid</td><td>{money(s.paid)}</td></tr>
      <tr><td colSpan={3}><b>Balance</b></td><td><b style={{ color: s.balance > 0 ? 'var(--red)' : 'var(--green)' }}>{money(s.balance)}</b></td></tr></tbody></table>
    {s.payments.map((x) => <div key={x.id} className="small"><b>{x.receipt_no}</b> · {when(x.created_at)} · {money(x.amount)} by {x.method}{x.reference ? ` (ref ${x.reference})` : ''} · {x.user_name}</div>)}
    <Err e={err} />
    {s.balance > 0.009 && <form className="row" onSubmit={payNow} style={{ marginTop: 10 }}>
      <input type="number" min="1" step="any" value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} placeholder={`Amount (balance ${money(s.balance)})`} required style={{ flex: 1, minWidth: 150 }} />
      <select value={p.method} onChange={(e) => setP({ ...p, method: e.target.value })} style={{ width: 120 }}><option value="cash">Cash</option><option value="transfer">Transfer</option><option value="pos">POS</option><option value="other">Other</option></select>
      <input value={p.reference} onChange={(e) => setP({ ...p, reference: e.target.value })} placeholder="Bank / POS ref" style={{ width: 160 }} />
      <button className="btn">Record payment</button></form>}
  </div>);
}

/** Printable invoice or receipt for a counter sale. */
export function PrintSale() {
  const { id, what } = useParams();
  const { data: s } = useData(() => get(`/sales/${id}`), [id]);
  if (!s) return <p>Loading…</p>;
  setTimeout(() => window.print(), 600);
  return (<div style={{ padding: 16, maxWidth: what === 'receipt' ? 380 : 800, margin: '0 auto', background: '#fff', minHeight: '100vh' }}>
    <div className="noprint row" style={{ marginBottom: 12 }}><button className="btn" onClick={() => window.print()}>🖨️ Print</button><Link className="btn ghost" to={`/sales/${s.id}`}>← Back</Link></div>
    <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '3px solid #0b4fd6', paddingBottom: 8, marginBottom: 12 }}>
      <div><div style={{ fontSize: 24, fontWeight: 900, color: '#0b4fd6' }}>DiiL Autos</div><div style={{ fontSize: 12 }}>Auto electrical repairs & installations</div></div>
      <div style={{ textAlign: 'right' }}><b style={{ fontSize: 18 }}>{s.number}</b><div style={{ fontSize: 12 }}>{when(s.created_at)}</div></div></div>
    <h2>{what === 'receipt' ? 'Payment receipt' : 'Invoice'}</h2><p>{s.customer}{s.customer_phone ? ` · ${s.customer_phone}` : ''}</p>
    <table><tbody>{s.items.map((i) => <tr key={i.id}><td>{i.description} × {i.qty}</td><td style={{ textAlign: 'right' }}>{money(i.qty * i.unit_price)}</td></tr>)}
      {what === 'receipt' && s.payments.map((p) => <tr key={p.id}><td><b>{p.receipt_no}</b> · {p.method}{p.reference ? ` · ${p.reference}` : ''}</td><td style={{ textAlign: 'right' }}>{money(p.amount)}</td></tr>)}
      <tr><td><b>Total</b></td><td style={{ textAlign: 'right' }}><b>{money(s.total)}</b></td></tr><tr><td>Paid</td><td style={{ textAlign: 'right' }}>{money(s.paid)}</td></tr>
      <tr><td><b>Balance</b></td><td style={{ textAlign: 'right' }}><b>{money(s.balance)}</b></td></tr></tbody></table>
    {what === 'receipt' && <p style={{ textAlign: 'center', fontWeight: 700 }}>{s.balance > 0.009 ? 'PART PAYMENT' : 'PAID IN FULL'}</p>}
    <p style={{ fontSize: 12, marginTop: 24 }}>Thank you for choosing DiiL Autos.</p>
  </div>);
}
