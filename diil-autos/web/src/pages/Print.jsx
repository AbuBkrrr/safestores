import { useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { get, money, when, vehicleName } from '../api.js';
import { QR, Err, useData } from '../components/ui.jsx';

/** Printable: QR tags, the customer's check-in slip (with release code), the invoice. */
export default function Print() {
  const { id, what } = useParams();
  const { data: j, error } = useData(() => get(`/jobs/${id}`), [id]);
  useEffect(() => { if (j) setTimeout(() => window.print(), 600); }, [j]);
  if (error) return <Err e={error} />;
  if (!j) return <p>Loading…</p>;
  const head = <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '3px solid #0b4fd6', paddingBottom: 8, marginBottom: 12 }}>
    <div><div style={{ fontSize: 26, fontWeight: 900, color: '#0b4fd6' }}>DiiL Autos</div><div style={{ fontSize: 12 }}>Car electronics · Brainbox & key programming · Repairs</div></div>
    <div style={{ textAlign: 'right' }}><b style={{ fontSize: 18 }}>{j.number}</b><div style={{ fontSize: 12 }}>{when(j.created_at)}</div></div></div>;
  return (<div style={{ padding: 16, maxWidth: 800, margin: '0 auto', background: '#fff', minHeight: '100vh' }}>
    <div className="noprint row" style={{ marginBottom: 12 }}><button className="btn" onClick={() => window.print()}>🖨️ Print</button><Link className="btn ghost" to={`/jobs/${j.id}`}>← Back to job</Link></div>
    {what === 'labels' && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>{j.tags.map((t) => <div key={t.code} style={{ border: '1.5px solid #000', borderRadius: 8, padding: 8, width: 240, display: 'flex', gap: 8, alignItems: 'center', pageBreakInside: 'avoid' }}>
      <QR text={t.code} size={90} /><div style={{ fontSize: 12 }}><b style={{ fontSize: 14 }}>DiiL Autos</b><br /><b>{t.label}</b><br />{j.number}<br />{vehicleName(j)} {j.plate}<br /><span style={{ fontSize: 10 }}>{t.code}</span></div></div>)}</div>}
    {what === 'slip' && <div>{head}
      <h2>Vehicle check-in slip</h2>
      <p><b>Customer:</b> {j.customer_name} · {j.customer_phone}<br /><b>{j.kind === 'device' ? 'Device' : 'Vehicle'}:</b> {vehicleName(j)} {j.plate} {j.vin && `· VIN ${j.vin}`}<br />
        {j.mileage && <>Mileage: {j.mileage} km · Fuel: {j.fuel_level || '—'}<br /></>}<b>Complaint:</b> {j.complaint || '—'}<br />{j.items_left && <>Items left in car: {j.items_left}<br /></>}{j.damage_notes && <>Damage on arrival: {j.damage_notes}<br /></>}
        Promised: {when(j.promised_at)}</p>
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', border: '2px dashed #0b4fd6', padding: 12, borderRadius: 8 }}><QR text={j.number} size={100} />
        <div><div>Release code</div><div style={{ fontSize: 34, fontWeight: 900, letterSpacing: 6 }}>{j.release_code || '••••••'}</div><div style={{ fontSize: 12 }}>Bring this slip to collect your {j.kind === 'device' ? 'device' : 'car'}. Keep the code private.</div></div></div>
      {j.signature && <p>Customer signature:<br /><img src={j.signature} alt="signature" style={{ height: 70 }} /></p>}</div>}
    {what === 'invoice' && <div>{head}
      <h2>Invoice</h2><p>{j.customer_name} · {j.customer_phone}<br />{vehicleName(j)} {j.plate} {j.vin && `· VIN ${j.vin}`}</p>
      <table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>
        {j.items.map((i) => <tr key={i.id}><td>{i.description}</td><td>{i.qty}</td><td>{money(i.unit_price)}</td><td>{money(i.qty * i.unit_price)}</td></tr>)}
        <tr><td colSpan={3}><b>Total</b></td><td><b>{money(j.total)}</b></td></tr><tr><td colSpan={3}>Paid</td><td>{money(j.paid)}</td></tr>
        <tr><td colSpan={3}><b>Balance</b></td><td><b>{money(j.balance)}</b></td></tr></tbody></table>
      {j.warranty_days ? <p>Warranty: {j.warranty_days} days from release.</p> : null}
      <p style={{ fontSize: 12, marginTop: 30 }}>Thank you for choosing DiiL Autos.</p></div>}
  </div>);
}
