import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { Alert } from './ui.jsx';

/**
 * Store Settings → Online payments. The store links its own bank account;
 * shopper payments are split by Paystack and settled straight to it — the
 * platform never holds the money. Only the last 4 digits are kept.
 */
export default function OnlinePaymentsCard({ onToast, autoLink }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const base = `/stores/${user.storeId}/payouts`;
  const [p, setP] = useState(null);
  const [banks, setBanks] = useState([]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ bankCode: '', accountNumber: '' });
  const [resolvedName, setResolvedName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isAdmin = user.role === 'admin';

  const load = () => api.get(base).then((r) => setP(r.data)).catch(() => setP(null));
  useEffect(() => { load(); }, [user.storeId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opens the "link a bank account" form, filled from the bank-transfer details when they match a Paystack bank.
  const startEdit = async () => {
    setError(''); setEditing(true); setResolvedName('');
    let list = banks;
    if (!list.length) {
      try { list = (await api.get(`${base}/banks`)).data; setBanks(list); } catch (err) { setError(err.response?.data?.error || t('common.errorGeneric')); return; }
    }
    const want = String(p?.transfer_bank_name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const match = want && list.find((b) => { const n = b.name.toLowerCase().replace(/[^a-z0-9]/g, ''); return n.includes(want) || want.includes(n); });
    const acct = String(p?.transfer_account_number || '').replace(/\D/g, '');
    if (match || acct) setForm({ bankCode: match?.code || '', accountNumber: acct });
    setTimeout(() => document.getElementById('po-bank')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50);
  };

  const check = async () => {
    setError(''); setResolvedName(''); setBusy(true);
    try { setResolvedName((await api.post(`${base}/resolve`, form)).data.accountName); } catch (err) { setError(err.response?.data?.error || t('common.errorGeneric')); } finally { setBusy(false); }
  };

  const link = async () => {
    setError(''); setBusy(true);
    try {
      const bankName = banks.find((b) => b.code === form.bankCode)?.name;
      setP((await api.put(base, { ...form, bankName })).data);
      setEditing(false); setForm({ bankCode: '', accountNumber: '' }); setResolvedName('');
      onToast?.(t('paymentsCard.linked'), 'success');
    } catch (err) { setError(err.response?.data?.error || t('common.errorGeneric')); } finally { setBusy(false); }
  };

  const [tr, setTr] = useState(null);
  const [trError, setTrError] = useState('');
  // Say what actually went wrong (no connection, no permission, server error…).
  const why = (err) => err.response?.data?.error
    || (!err.response ? t('paymentsCard.noConnection') : `${t('common.errorGeneric')} (${err.response.status})`);
  const saveTransfer = async (enable) => {
    setTrError('');
    try {
      const { data } = await api.patch(base, { transfer: tr || {}, ...(enable === undefined ? {} : { transferEnabled: enable }) });
      setP(data); setTr(null);
      onToast?.(t('paymentsCard.transferSaved'), 'success');
    } catch (err) { setTrError(why(err)); }
  };
  const toggleTransfer = (on) => saveTransfer(on);
  const toggle = async (key, value) => {
    setError('');
    try { setP((await api.patch(base, { [key]: value })).data); } catch (err) { setError(err.response?.data?.error || t('common.errorGeneric')); }
  };

  // Came from the dashboard's "Get paid straight to your bank": open the link form at once.
  useEffect(() => {
    if (autoLink && p && !p.connected && isAdmin && p.gatewayConfigured && p.currencySupported && !editing) {
      startEdit(); setTimeout(() => document.getElementById('payments')?.scrollIntoView({ behavior: 'smooth' }), 100);
    }
  }, [autoLink, p?.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  // The transfer form picks from the bank list so the account can be checked with the bank.
  useEffect(() => {
    if (isAdmin && p?.gatewayConfigured && p?.currencySupported && !banks.length) api.get(`${base}/banks`).then((r) => setBanks(r.data)).catch(() => {});
  }, [p?.gatewayConfigured]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p) return null;
  const verifyOn = p.gatewayConfigured && p.currencySupported;
  const trv = tr ?? { bankCode: p.transfer_bank_code || '', bankName: p.transfer_bank_name || '', accountNumber: p.transfer_account_number || '', accountName: p.transfer_account_name || '', note: p.transfer_note || '' };
  const unavailable = !p.gatewayConfigured ? t('paymentsCard.notConfigured') : !p.currencySupported ? t('paymentsCard.currencyUnsupported', { currency: p.currency }) : '';

  return (
    <div className="card">
      <h3>💳 {t('paymentsCard.title')}</h3>
      <p className="help-text">{t('paymentsCard.intro')}</p>
      {p.commissionPct > 0 && <p className="help-text">{t('paymentsCard.commission', { pct: p.commissionPct })}</p>}
      <Alert type="error">{error}</Alert>
      {unavailable && <Alert type="info">{unavailable}</Alert>}

      {p.connected && !editing && (
        <div className="mt-1">
          <p>✅ {t('paymentsCard.linkedTo', { name: p.payout_account_name, bank: p.payout_bank_name || '', last4: p.payout_account_last4 })}</p>
          {isAdmin && <button type="button" className="btn small secondary" onClick={startEdit}>{t('paymentsCard.change')}</button>}
        </div>
      )}

      {!unavailable && isAdmin && (!p.connected || editing) && (
        editing ? (
          <div className="mt-1">
            <div className="form-group">
              <label htmlFor="po-bank">{t('paymentsCard.bank')}</label>
              <select id="po-bank" value={form.bankCode} onChange={(e) => { setForm({ ...form, bankCode: e.target.value }); setResolvedName(''); }}>
                <option value="">—</option>
                {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="po-acct">{t('paymentsCard.accountNumber')}</label>
              <input id="po-acct" inputMode="numeric" autoComplete="off" value={form.accountNumber} onChange={(e) => { setForm({ ...form, accountNumber: e.target.value.replace(/\D/g, '') }); setResolvedName(''); }} />
            </div>
            {resolvedName && <Alert type="success">{t('paymentsCard.accountName', { name: resolvedName })}</Alert>}
            <div className="flex">
              {!resolvedName
                ? <button type="button" className="btn small" disabled={busy || !form.bankCode || form.accountNumber.length < 6} onClick={check}>{t('paymentsCard.check')}</button>
                : <button type="button" className="btn small" disabled={busy} onClick={link}>{t('paymentsCard.confirmLink')}</button>}
              <button type="button" className="btn small secondary" onClick={() => setEditing(false)}>{t('common.cancel')}</button>
            </div>
            <p className="help-text">{t('paymentsCard.privacy')}</p>
          </div>
        ) : <button type="button" className="btn small mt-1" onClick={startEdit}>{t('paymentsCard.linkAccount')}</button>
      )}

      {isAdmin && (
        <div className="mt-1" style={{ borderTop: '1px solid var(--border, #e5e7eb)', paddingTop: 10 }}>
          <strong>🏦 {t('paymentsCard.transferTitle')}</strong>
          <p className="help-text">{t('paymentsCard.transferHelp')}</p>
          <div className="grid grid-2">
            <div className="form-group"><label htmlFor="tr-bank">{t('paymentsCard.bank')}</label>
              {verifyOn
                ? <select id="tr-bank" value={trv.bankCode} onChange={(e) => setTr({ ...trv, bankCode: e.target.value, bankName: banks.find((b) => b.code === e.target.value)?.name || '' })}>
                    <option value="">—</option>
                    {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
                  </select>
                : <input id="tr-bank" value={trv.bankName} onChange={(e) => setTr({ ...trv, bankName: e.target.value })} placeholder="e.g. GTBank, Opay, Moniepoint" />}
            </div>
            <div className="form-group"><label htmlFor="tr-acct">{t('paymentsCard.accountNumber')}</label><input id="tr-acct" inputMode="numeric" value={trv.accountNumber} onChange={(e) => setTr({ ...trv, accountNumber: e.target.value.replace(/[^0-9A-Za-z-]/g, '') })} /></div>
            <div className="form-group"><label htmlFor="tr-name">{t('paymentsCard.transferAccountName')}</label><input id="tr-name" value={trv.accountName} readOnly={verifyOn} placeholder={verifyOn ? t('paymentsCard.transferNameFromBank') : ''} onChange={(e) => setTr({ ...trv, accountName: e.target.value })} /></div>
            <div className="form-group"><label htmlFor="tr-note">{t('paymentsCard.transferNote')}</label><input id="tr-note" value={trv.note} onChange={(e) => setTr({ ...trv, note: e.target.value })} placeholder={t('paymentsCard.transferNotePh')} /></div>
          </div>
          {p.transfer_account_number && !tr && (p.transfer_verified_at
            ? <p className="help-text">✅ {t('paymentsCard.transferVerified')}</p>
            : verifyOn && <Alert type="info">⚠ {t('paymentsCard.transferNotVerified')}</Alert>)}
          <div className="flex" style={{ gap: 8 }}>
            {trError && <Alert type="error">{trError}</Alert>}
            <button type="button" className="btn small" onClick={() => saveTransfer()}>{verifyOn ? t('paymentsCard.transferCheckSave') : t('paymentsCard.transferSave')}</button>
          </div>
        </div>
      )}

      {isAdmin && (
        <div className="mt-1">
          <label className="flex"><input type="checkbox" checked={!!p.transfer_enabled} onChange={(e) => toggleTransfer(e.target.checked)} /> {t('paymentsCard.acceptTransfer')}</label>
          <label className="flex"><input type="checkbox" checked={!!p.online_payments_enabled} disabled={!p.connected} onChange={(e) => toggle('onlinePaymentsEnabled', e.target.checked)} /> {t('paymentsCard.acceptOnline')}</label>
          {!p.connected && <div className="help-text" style={{ margin: '2px 0 8px 24px' }}>
            {unavailable || t('paymentsCard.onlineNeedsLink')}
            {!unavailable && !editing && <> <button type="button" className="btn small" onClick={startEdit}>{t('paymentsCard.linkAccount')}</button></>}
          </div>}
          <label className="flex"><input type="checkbox" checked={p.pay_on_delivery_enabled !== false} onChange={(e) => toggle('payOnDeliveryEnabled', e.target.checked)} /> {t('paymentsCard.acceptOnDelivery')}</label>
        </div>
      )}
    </div>
  );
}
