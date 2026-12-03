import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../api/client.js';
import { formatCurrency } from '../utils/currency.js';
import { BrandFooter } from '../components/ui.jsx';
import TransferDetails from '../components/TransferDetails.jsx';
import OrderChat from '../components/OrderChat.jsx';

// Steps follow the store's choice of pickup or delivery once it has reviewed the order.
const stepsFor = (method) => (method === 'delivery'
  ? ['placed', 'confirmed', 'out_for_delivery', 'fulfilled']
  : method === 'pickup' ? ['placed', 'confirmed', 'ready_for_pickup', 'fulfilled'] : ['placed', 'confirmed', 'fulfilled']);

/** Public order-tracking page for online shoppers (link shown after checkout). */
export default function TrackOrder() {
  const { t } = useTranslation();
  const { token } = useParams();
  const [params] = useSearchParams();
  const [payMsg, setPayMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentBusy, setSentBusy] = useState(false);
  const paymentSent = async () => {
    setSentBusy(true);
    try {
      const { data } = await api.post(`/public/marketplace-orders/${encodeURIComponent(token)}/payment-sent`);
      setO((cur) => ({ ...cur, transfer_sent_at: data.transfer_sent_at || new Date().toISOString() }));
    } catch (err) { setError(err.response?.data?.error || t('common.errorGeneric')); } finally { setSentBusy(false); }
  };
  const [o, setO] = useState(null);
  const [error, setError] = useState('');

  // Back from Paystack checkout (?reference=… or ?trxref=…): confirm with the server first.
  useEffect(() => {
    const ref = params.get('reference') || params.get('trxref');
    if (!ref) return;
    // Bank transfers and some cards take a moment at Paystack: keep checking for about 2 minutes.
    let stop = false; let tries = 0;
    const check = () => api.post(`/marketplace/orders/${encodeURIComponent(token)}/verify`, { reference: ref })
      .then((r) => {
        if (stop) return null;
        if (!r.data.paid && ++tries < 12) { setPayMsg(t('trackPage.paymentChecking', 'Checking your payment with Paystack…')); setTimeout(check, 10000); }
        else setPayMsg(r.data.paid ? t('trackPage.paymentReceived') : t('trackPage.paymentNotConfirmed'));
        return api.get(`/public/marketplace-orders/${encodeURIComponent(token)}`).then((x) => !stop && setO(x.data));
      })
      .catch(() => { if (!stop && ++tries < 12) setTimeout(check, 10000); else if (!stop) setPayMsg(t('trackPage.paymentNotConfirmed')); });
    check();
    return () => { stop = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const recheck = () => {
    setPayMsg(t('trackPage.paymentChecking', 'Checking your payment with Paystack…'));
    api.post(`/marketplace/orders/${encodeURIComponent(token)}/verify`, {})
      .then((r) => { setPayMsg(r.data.paid ? t('trackPage.paymentReceived') : t('trackPage.paymentNotConfirmed')); return api.get(`/public/marketplace-orders/${encodeURIComponent(token)}`); })
      .then((r) => setO(r.data)).catch(() => setPayMsg(t('trackPage.paymentNotConfirmed')));
  };

  const payNow = async () => {
    setBusy(true);
    try {
      let res;
      try { res = await api.post(`/marketplace/orders/${encodeURIComponent(token)}/pay`, {}); } catch (err) {
        if (err.response?.data?.code !== 'EMAIL_REQUIRED') throw err;
        const email = prompt(t('trackPage.emailPrompt'));
        if (!email) return;
        res = await api.post(`/marketplace/orders/${encodeURIComponent(token)}/pay`, { email });
      }
      window.location.assign(res.data.authorizationUrl);
    } catch (err) {
      setPayMsg(err.response?.data?.error || t('common.errorGeneric'));
    } finally { setBusy(false); }
  };

  useEffect(() => {
    const load = () => api.get(`/public/marketplace-orders/${encodeURIComponent(token)}`).then((r) => setO(r.data)).catch(() => setError(t('trackPage.notFound')));
    load();
    const id = setInterval(load, 60000); // refresh while the page is open
    return () => clearInterval(id);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const c = o ? { code: o.currency_code, symbol: o.currency_symbol } : undefined;
  const STEPS = stepsFor(o?.fulfilment_method);
  const stepIndex = o ? (o.status === 'cancelled' ? -1 : STEPS.indexOf(o.status)) : 0;

  return (
    <div className="auth-screen">
      <div className="card" style={{ width: '100%', maxWidth: 520 }}>
        {error && <p>{error}</p>}
        {o && (
          <>
            <h1 style={{ fontSize: 22 }}>{o.store_name}</h1>
            <p className="muted">{t('trackPage.reference')}: <strong>{o.reference}</strong> · {new Date(o.created_at).toLocaleString()}</p>
            {o.status === 'cancelled' ? <div className="alert error">{t('trackPage.cancelled')}{o.cancel_reason ? ` — ${o.cancel_reason}` : ''}{o.payment_status === 'refund_due' && <div>{t('trackPage.refundPending')}</div>}{o.payment_status === 'refunded' && <div>{t('trackPage.refundDone')}</div>}</div> : (
              <ol className="track-steps">
                {STEPS.map((s, i) => <li key={s} className={i <= stepIndex ? 'done' : ''}>{t(`trackPage.steps.${s === 'fulfilled' && o.fulfilment_method ? `fulfilled_${o.fulfilment_method}` : s}`)}</li>)}
              </ol>
            )}
            {o.status_note && o.status !== 'cancelled' && <div className="alert info">{t('trackPage.storeNote')}: {o.status_note}</div>}
            {payMsg && <div className={`alert ${o.payment_status === 'paid' ? 'success' : 'info'}`}>{payMsg}</div>}
            <p>
              {o.payment_status === 'paid'
                ? <span className="badge active">✅ {t('trackPage.paid')}</span>
                : <span className="badge pending">{o.payment_method === 'online' || o.payment_method === 'transfer' ? t('trackPage.awaitingPayment') : t('trackPage.payOnDelivery')}</span>}
            </p>
            {o.payment_status !== 'paid' && o.status !== 'cancelled' && o.transfer && <TransferDetails transfer={o.transfer} amount={o.total} reference={o.reference} />}
            {o.payment_status !== 'paid' && o.status !== 'cancelled' && o.payment_method === 'transfer' && (
              o.transfer_sent_at
                ? <div className="alert success">✅ {t('trackPage.paymentSentDone')}</div>
                : <button className="btn" style={{ width: '100%', marginTop: 8 }} disabled={sentBusy} onClick={paymentSent}>💸 {t('trackPage.paymentSentButton')}</button>
            )}
            {o.payment_status !== 'paid' && o.status !== 'cancelled' && o.can_pay_online && (
              <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
                {o.payment_method === 'online' && o.payment_status === 'pending' && <button className="btn" onClick={recheck}>🔄 {t('trackPage.alreadyPaid', 'I already paid: check again')}</button>}
                <button className={`btn ${o.payment_method === 'online' && o.payment_status === 'pending' ? 'secondary' : ''}`} disabled={busy} onClick={payNow}>{t('trackPage.payNow')}</button>
              </div>
            )}
            <div className="mt-1">
              {o.items.map((i, idx) => <div key={idx} className="flex-between"><span>{i.name} × {i.quantity}</span><span>{formatCurrency(i.unit_price * i.quantity, c)}</span></div>)}
              <div className="flex-between" style={{ fontWeight: 700, marginTop: 6 }}><span>{t('checkout.total')}</span><span>{formatCurrency(o.total, c)}</span></div>
            </div>
            <OrderChat token={token} storeName={o.store_name} />
            {o.store_phone && <p className="mt-1">{t('trackPage.questions')} <a href={`tel:${o.store_phone}`}>{o.store_phone}</a></p>}
          </>
        )}
        <BrandFooter />
      </div>
    </div>
  );
}
