import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';

/**
 * Dashboard nudge for a store that has not linked its bank account yet: once
 * linked, Paystack splits every online payment at the moment the customer pays,
 * so the store's share goes to its own bank and SAFE Stores only keeps the
 * agreed commission. Hidden once linked, on the desktop edition, and for non-admins.
 */
export default function GetPaidCard() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [p, setP] = useState(null);
  useEffect(() => {
    if (user?.role !== 'admin' || !user.storeId || import.meta.env.VITE_EDITION === 'desktop') return;
    api.get(`/stores/${user.storeId}/payouts`).then((r) => setP(r.data)).catch(() => {});
  }, [user?.role, user?.storeId]);
  if (!p || p.connected || !p.gatewayConfigured || !p.currencySupported) return null;
  return (
    <div className="card" style={{ borderLeft: '4px solid var(--primary, #0f7180)' }}>
      <h3 style={{ marginTop: 0 }}>💳 {t('getPaid.title', 'Get paid straight to your bank')}</h3>
      <p className="help-text" style={{ margin: '4px 0 10px' }}>
        {t('getPaid.body', 'Link your bank account once. When a customer pays online (card or bank transfer), Paystack splits the payment at that moment: your share goes to your own account and SAFE Stores keeps only the agreed commission. We never hold your money.')}
        {p.commissionPct > 0 && ` ${t('getPaid.commission', { pct: p.commissionPct, defaultValue: 'Commission: {{pct}}%.' })}`}
      </p>
      <Link className="btn" to="/settings#payments">{t('getPaid.link', 'Link my bank account (2 minutes)')}</Link>
    </div>
  );
}
