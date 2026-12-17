import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import LabelPrinterSetup from '../components/LabelPrinterSetup.jsx';
import { TagContact } from '../components/OwnerSettings.jsx';
import { labelCanvas, labelSettings, fitText, printLabels } from '../utils/labelPrinter.js';
import { useParams, Link } from 'react-router-dom';
import { get, post, me, money, when, vehicleName } from '../api.js';
import { QR, Err, useData } from '../components/ui.jsx';
import { ShopHead, Receipt } from '../components/Receipt.jsx';

/** What a tag's QR holds: a link that opens the job (any phone camera), which the app's scanner also reads. */
export const tagLink = (code) => `${window.location.origin}/scan?code=${encodeURIComponent(code)}`;

/** Splits text into at most `max` lines that fit `maxW` (the last one is shrunk / cut by fitText). */
function wrap(g, text, maxW, px, bold, max) {
  g.font = `${bold ? '700 ' : ''}${px}px Arial, Helvetica, sans-serif`;
  const rows = []; let cur = '';
  for (const word of String(text).split(/\s+/)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && g.measureText(next).width > maxW && rows.length < max - 1) { rows.push(cur); cur = word; } else cur = next;
  }
  if (cur) rows.push(cur);
  return rows;
}

/** One QR tag for a Bluetooth label printer: QR on the left; shop, address, phone, tag, job and code on the right. */
async function drawTag(t, j, shop = {}, st = labelSettings()) {
  const c = labelCanvas(st); const g = c.getContext('2d');
  const m = 10; const q = Math.min(c.height - 2 * m, Math.round(c.width * 0.4));
  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, tagLink(t.code), { margin: 0, width: q, errorCorrectionLevel: 'M' });
  g.imageSmoothingEnabled = false; g.drawImage(qr, m, (c.height - q) / 2, q, q);
  const x = m + q + 10; const W = c.width - x - m; const H = c.height;
  // DiiL Autos, address, phone, then the tag's name and the tag code (job number + its own part).
  // DiiL Autos, address and phone (smaller, centred), then the tag's name and the tag code (job number + its own part).
  const lines = [['DiiL Autos', 0.12, true, 1], [shop.tag_address, 0.066, false, 3, 'center'], [shop.tag_phone && `Tel: ${shop.tag_phone}`, 0.075, true, 1, 'center'],
    [t.label, 0.1, true, 2], [t.code, 0.085, true, 1]]; // the code already starts with the job number
  const sized = lines.filter(([text]) => text).map(([text, k, bold, max, align = 'left']) => { const px = Math.max(16, Math.round(H * k)); return { rows: wrap(g, text, W, px, bold, max), px, bold, align }; });
  const total = sized.reduce((n, l) => n + l.rows.length * Math.round(l.px * 1.15), 0);
  let y = Math.max(m, (H - total) / 2);
  for (const l of sized) for (const r of l.rows) y += fitText(g, r, l.align === 'center' ? x + W / 2 : x, y, W, l.px, { bold: l.bold, min: 16, align: l.align }); // thermal heads lose thin, tiny text
  return c;
}

function BluetoothTags({ j, shop, pick, setPick, reload }) {
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [text, setText] = useState('');
  const chosen = j.tags.filter((t) => pick[t.code] !== false);
  const go = async () => { setErr(''); setMsg(''); setBusy(true); try { setMsg(await printLabels(await Promise.all(chosen.map((t) => drawTag(t, j, shop))))); } catch (e) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  // Type a tag that isn't on the job yet: it is added to the job (so its QR code works) and printed with the others.
  const add = async (e) => { e.preventDefault(); const label = text.trim(); if (!label) return; setErr(''); try { await post(`/jobs/${j.id}/tags`, { label }); setText(''); reload(); } catch (x) { setErr(x.message || String(x)); } };
  return (<div className="noprint" style={{ marginBottom: 12 }}>
    <div className="row" style={{ marginBottom: 6 }}>{j.tags.map((t) => <label key={t.code} className="row" style={{ margin: 0, fontWeight: 500 }}><input type="checkbox" style={{ width: 'auto' }} checked={pick[t.code] !== false} onChange={(e) => setPick({ ...pick, [t.code]: e.target.checked })} /> {t.label}</label>)}</div>
    <form className="row" onSubmit={add} style={{ marginBottom: 8 }}><input value={text} maxLength={60} placeholder="Type another tag to print, e.g. Headlight" style={{ maxWidth: 320 }} onChange={(e) => setText(e.target.value)} /><button className="btn sm ghost" disabled={!text.trim()}>+ Add tag</button></form>
    <div className="row"><button className="btn" disabled={busy || !chosen.length} onClick={go}>🏷 {busy ? 'Printing…' : `Print ${chosen.length} tag${chosen.length === 1 ? '' : 's'} on the label printer`}</button></div>
    {err && <Err e={err} />}{msg && <div className="ok">{msg}</div>}
    <LabelPrinterSetup />
  </div>);
}

/** Printable: QR tags, the customer's check-in slip (with release code), the invoice. */
export default function Print() {
  const { id, what } = useParams();
  const { data: j, error, reload } = useData(() => get(`/jobs/${id}`), [id]);
  const [pick, setPick] = useState({}); // tags left unticked are not printed
  const { data: shop, reload: reloadShop } = useData(() => get('/settings').catch(() => ({})), []);
  useEffect(() => { if (j && shop && what !== 'labels' && !(me()?.role === 'cashier' && what !== 'receipt')) setTimeout(() => window.print(), 600); }, [j, shop]); // eslint-disable-line react-hooks/exhaustive-deps
  if (me()?.role === 'cashier' && what !== 'receipt') return <p style={{ padding: 20 }}>The cashier prints receipts only. <Link to={`/jobs/${id}`}>Back to job</Link></p>;
  if (error) return <Err e={error} />;
  if (!j) return <p>Loading…</p>;
  const head = (title) => <ShopHead shop={shop || {}} title={title} number={j.number} date={j.created_at} wide />;
  return (<div style={{ padding: 16, maxWidth: 800, margin: '0 auto', background: '#fff', minHeight: '100vh' }}>
    <div className="noprint row" style={{ marginBottom: 12 }}><button className="btn" onClick={() => window.print()}>🖨️ Print{what === 'labels' ? ' on paper' : ''}</button><Link className="btn ghost" to={`/jobs/${j.id}`}>← Back to job</Link></div>
    {what === 'labels' && <BluetoothTags j={j} shop={shop || {}} pick={pick} setPick={setPick} reload={reload} />}
    {what === 'labels' && me()?.role === 'owner' && <div className="noprint"><TagContact onSaved={reloadShop} /></div>}
    {what === 'labels' && me()?.role !== 'owner' && shop && !shop.tag_phone && !shop.tag_address && <p className="small muted noprint">No shop phone or address on tags yet: the owner adds them on this page or Staff → Tag contact details.</p>}
    {what === 'labels' && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>{j.tags.filter((t) => pick[t.code] !== false).map((t) => <div key={t.code} style={{ border: '1.5px solid #000', borderRadius: 8, padding: 8, width: 240, display: 'flex', gap: 8, alignItems: 'center', pageBreakInside: 'avoid' }}>
      <QR text={tagLink(t.code)} size={90} /><div style={{ fontSize: 11, lineHeight: 1.3, minWidth: 0 }}><b style={{ fontSize: 14 }}>DiiL Autos</b>{(shop?.tag_address || shop?.tag_phone) && <div style={{ textAlign: 'center', lineHeight: 1.25, margin: '1px 0' }}>{shop.tag_address && <div style={{ fontSize: 9 }}>{shop.tag_address}</div>}{shop.tag_phone && <div style={{ fontSize: 10, fontWeight: 700 }}>Tel: {shop.tag_phone}</div>}</div>}<b style={{ fontSize: 12, wordBreak: 'break-word' }}>{t.label}</b><br /><b style={{ fontSize: 11 }}>{t.code}</b></div></div>)}</div>}
    {what === 'slip' && <div>{head('Vehicle check-in slip')}
      <p><b>Customer:</b> {j.customer_name} · {j.customer_phone}<br /><b>{j.kind === 'device' ? 'Device' : 'Vehicle'}:</b> {vehicleName(j)} {j.plate} {j.vin && `· VIN ${j.vin}`}<br />
        {j.mileage && <>Mileage: {j.mileage} km · Fuel: {j.fuel_level || '—'}<br /></>}<b>Complaint:</b> {j.complaint || '—'}<br />{j.items_left && <>Items left in car: {j.items_left}<br /></>}{j.damage_notes && <>Damage on arrival: {j.damage_notes}<br /></>}
        Promised: {when(j.promised_at)}</p>
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', border: '2px dashed #0b4fd6', padding: 12, borderRadius: 8 }}><QR text={j.number} size={100} />
        <div><div>Release code</div><div style={{ fontSize: 34, fontWeight: 900, letterSpacing: 6 }}>{j.release_code || '••••••'}</div><div style={{ fontSize: 12 }}>Bring this slip to collect your {j.kind === 'device' ? 'device' : 'car'}. Keep the code private.</div></div></div>
      {j.signature && <p>Customer signature:<br /><img src={j.signature} alt="signature" style={{ height: 70 }} /></p>}</div>}
    {what === 'receipt' && <Receipt shop={shop || {}} number={j.number} date={j.created_at} customer={`${j.customer_name}${j.customer_phone ? ` · ${j.customer_phone}` : ''}`}
      extra={`${vehicleName(j)} ${j.plate || ''}`.trim()} items={j.items} subtotal={j.subtotal} discount={j.discount} discountPct={j.discount_pct} payments={j.payments} total={j.total} paid={j.paid} balance={j.balance} />}
    {what === 'invoice' && <div>{head('Invoice')}
      <p>{j.customer_name} · {j.customer_phone}<br />{vehicleName(j)} {j.plate} {j.vin && `· VIN ${j.vin}`}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>
        {j.items.map((i) => <tr key={i.id}><td>{i.description}</td><td>{i.qty}</td><td>{money(i.unit_price)}</td><td>{money(i.qty * i.unit_price)}</td></tr>)}
        {j.discount > 0 && <><tr><td colSpan={3}>Subtotal</td><td>{money(j.subtotal)}</td></tr><tr><td colSpan={3}>Discount ({j.discount_pct}%)</td><td>-{money(j.discount)}</td></tr></>}
        <tr><td colSpan={3}><b>Total</b></td><td><b>{money(j.total)}</b></td></tr><tr><td colSpan={3}>Paid</td><td>{money(j.paid)}</td></tr>
        <tr><td colSpan={3}><b>Balance</b></td><td><b>{money(j.balance)}</b></td></tr></tbody></table>
      {j.warranty_days ? <p>Warranty: {j.warranty_days} days from release.</p> : null}
      <p style={{ fontSize: 12, marginTop: 30 }}>Thank you for choosing DiiL Autos.</p></div>}
  </div>);
}
