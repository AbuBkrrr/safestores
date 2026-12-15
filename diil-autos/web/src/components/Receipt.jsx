// Printed paperwork: the shop header (logo, what we do, address, phone) and the
// till-roll receipt, laid out to fit any paper from 58 mm thermal rolls to A4.
import { money, when } from '../api.js';

export const TAGLINE = 'Key programming & diagnosis';

/** Logo, tagline, address and phone, centred (receipt) or beside the job number (A4 papers). */
export function ShopHead({ shop = {}, number, date, wide = false }) {
  const contact = <>{shop.tag_address && <div>{shop.tag_address}</div>}{shop.tag_phone && <div>Tel: {shop.tag_phone}</div>}</>;
  if (!wide) {
    return (<div className="rc-head">
      <img src="/logo.png" alt="DiiL Autos" className="rc-logo" />
      <div className="rc-tag">{TAGLINE}</div>
      <div className="rc-contact">{contact}</div>
    </div>);
  }
  return (<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, borderBottom: '3px solid #0b4fd6', paddingBottom: 8, marginBottom: 12 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <img src="/logo.png" alt="DiiL Autos" style={{ height: 64 }} />
      <div style={{ fontSize: 12, lineHeight: 1.4 }}><b>{TAGLINE}</b>{contact}</div>
    </div>
    <div style={{ textAlign: 'right' }}><b style={{ fontSize: 18 }}>{number}</b><div style={{ fontSize: 12 }}>{when(date)}</div></div>
  </div>);
}

const Line = ({ left, right, bold, small }) => (<div className={`rc-line${bold ? ' b' : ''}${small ? ' s' : ''}`}><span>{left}</span><span>{right}</span></div>);

/**
 * A till-roll receipt. `items` are { description, qty, unit_price }; `payments` are
 * { receipt_no, method, reference, amount, created_at }.
 */
export function Receipt({ shop, title = 'Payment receipt', number, date, customer, extra, items = [], payments = [], subtotal, discount, discountPct, total, paid, balance }) {
  return (<div className="receipt">
    <style>{'@page { margin: 3mm; }'}</style>
    <ShopHead shop={shop} />
    <div className="rc-rule" />
    <div className="rc-title">{title}</div>
    <Line left={number} right={when(date)} small />
    {customer && <div className="rc-text">{customer}</div>}
    {extra && <div className="rc-text">{extra}</div>}
    {items.length > 0 && <><div className="rc-rule" />
      {items.map((i, n) => <div key={i.id || n} className="rc-item">
        <div className="rc-desc">{i.description}</div>
        <Line left={`${i.qty} × ${money(i.unit_price)}`} right={money(i.qty * i.unit_price)} small />
      </div>)}</>}
    <div className="rc-rule" />
    {discount > 0 && <><Line left="Subtotal" right={money(subtotal)} /><Line left={`Discount (${discountPct}%)`} right={`-${money(discount)}`} /></>}
    <Line left="Total" right={money(total)} bold />
    {payments.map((p, n) => <Line key={p.id || n} left={<>Paid · {p.method}{p.reference ? ` · ${p.reference}` : ''}<br /><span className="rc-muted">{p.receipt_no}{p.created_at ? ` · ${when(p.created_at)}` : ''}</span></>} right={money(p.amount)} />)}
    {!payments.length && <Line left="Paid" right={money(paid)} />}
    <Line left="Balance" right={money(balance)} bold />
    <div className="rc-rule thick" />
    <div className="rc-status">{balance > 0.009 ? 'PART PAYMENT' : 'PAID IN FULL'}</div>
    <div className="rc-thanks">Thank you for choosing DiiL Autos.</div>
  </div>);
}
