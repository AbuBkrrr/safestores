// ------------------------------------------------------------
// Storefront online payments that settle DIRECTLY to each store.
//
//   Store admin:  link a bank account → we create a Paystack subaccount
//                 (only the subaccount code + last 4 digits are stored).
//   Shopper:      chooses "Pay online" → Paystack checkout naming that
//                 subaccount → Paystack settles to the store's bank.
//   Confirmation: by Paystack webhook and by the shopper's return redirect;
//                 both re-verify with Paystack's API and check amount,
//                 currency and that the money went to THIS store.
//
// The platform never receives or holds shopper funds.
// ------------------------------------------------------------
const crypto = require('crypto');
const db = require('../config/db');
const paystack = require('../utils/paystack');
const { logActivity } = require('../utils/activityLog');
const { emitToStore } = require('../realtime');
const settlements = require('./settlementsController');

function frontendBase() {
  return (process.env.FRONTEND_URL || 'http://localhost:5173').split(',')[0].trim().replace(/\/$/, '');
}

async function storeCurrency(storeId) {
  const { rows } = await db.query(
    `SELECT COALESCE(s.currency_code, c.code) AS code FROM stores s LEFT JOIN currency_settings c ON c.id = 'default' WHERE s.id = $1`, [storeId]
  );
  return rows[0]?.code || 'NGN';
}

function gatewayUnavailable(res, currency) {
  if (!paystack.isConfigured) return res.status(503).json({ error: 'Online payments are not set up on this platform yet.', code: 'GATEWAY_NOT_CONFIGURED' });
  if (currency && !paystack.SUPPORTED_CURRENCIES.includes(currency)) {
    return res.status(400).json({ error: `Online payments aren't available for ${currency} yet. Supported: ${paystack.SUPPORTED_CURRENCIES.join(', ')}.`, code: 'CURRENCY_NOT_SUPPORTED' });
  }
  return null;
}

// ---------------- store admin ----------------

// GET /api/stores/:storeId/payouts
async function getPayouts(req, res) {
  const { rows } = await db.query(
    `SELECT payout_provider, payout_subaccount_code IS NOT NULL AS connected, payout_bank_name, payout_account_last4, payout_account_name,
            payout_connected_at, online_payments_enabled, pay_on_delivery_enabled,
            transfer_enabled, transfer_bank_name, transfer_account_number, transfer_account_name, transfer_note, transfer_bank_code, transfer_verified_at FROM stores WHERE id = $1`,
    [req.params.storeId]
  );
  const currency = await storeCurrency(req.params.storeId);
  res.json({
    ...rows[0],
    currency,
    gatewayConfigured: paystack.isConfigured,
    currencySupported: paystack.SUPPORTED_CURRENCIES.includes(currency),
    commissionPct: (await settlements.terms(db, req.params.storeId)).commissionPct,
  });
}

// GET /api/stores/:storeId/payouts/banks
async function listBanks(req, res) {
  const currency = await storeCurrency(req.params.storeId);
  if (gatewayUnavailable(res, currency)) return undefined;
  try { return res.json(await paystack.listBanks(currency)); } catch (err) { return res.status(502).json({ error: err.message }); }
}

// Tell "Paystack isn't set up / key rejected" apart from "account not found",
// so a server misconfiguration isn't reported as the store's typo.
function accountCheckError(res, err) {
  const msg = String(err?.message || '');
  if (/invalid key|unauthori[sz]ed|not configured|secret key|HTTP 401|HTTP 403/i.test(msg)) {
    console.error('Paystack account check failed — check PAYSTACK_SECRET_KEY:', msg);
    return res.status(503).json({ error: 'Online payments are not set up correctly on the server yet (payment key missing or invalid). Please contact SAFE Stores support.' });
  }
  if (/HTTP 5\d\d|fetch failed|ETIMEDOUT|ECONNRESET|ENOTFOUND/i.test(msg)) {
    return res.status(502).json({ error: 'Could not reach the payment provider. Please try again in a minute.' });
  }
  return res.status(400).json({ error: `We could not verify that account${msg ? ` (${msg})` : ''}. Check the bank and the 10-digit account number.` });
}

// POST /api/stores/:storeId/payouts/resolve { bankCode, accountNumber }
async function resolveAccount(req, res) {
  const { bankCode, accountNumber } = req.body || {};
  if (!bankCode || !/^\d{6,20}$/.test(String(accountNumber || ''))) return res.status(400).json({ error: 'Choose a bank and enter a valid account number' });
  if (gatewayUnavailable(res)) return undefined;
  try {
    const r = await paystack.resolveAccount(String(accountNumber), String(bankCode));
    return res.json({ accountName: r.accountName });
  } catch (err) {
    return accountCheckError(res, err);
  }
}

// PUT /api/stores/:storeId/payouts { bankCode, bankName, accountNumber }
// Creates or updates the store's subaccount. The full account number is
// passed to Paystack and never stored here.
async function connectPayouts(req, res) {
  const { storeId } = req.params;
  const { bankCode, bankName, accountNumber } = req.body || {};
  if (!bankCode || !/^\d{6,20}$/.test(String(accountNumber || ''))) return res.status(400).json({ error: 'Choose a bank and enter a valid account number' });
  const currency = await storeCurrency(storeId);
  if (gatewayUnavailable(res, currency)) return undefined;

  const { rows: s } = await db.query('SELECT name, phone, payout_subaccount_code FROM stores WHERE id = $1', [storeId]);
  const { rows: u } = await db.query('SELECT email FROM users WHERE id = $1', [req.user.sub]);
  let resolved;
  try {
    resolved = await paystack.resolveAccount(String(accountNumber), String(bankCode));
  } catch (err) {
    return accountCheckError(res, err);
  }
  let sub;
  try {
    sub = await paystack.upsertSubaccount({
      code: s[0]?.payout_subaccount_code || null, businessName: s[0]?.name || 'Store', bankCode: String(bankCode),
      accountNumber: String(accountNumber), email: u[0]?.email, phone: s[0]?.phone,
    });
  } catch (err) {
    return res.status(502).json({ error: `Paystack could not save the account: ${err.message}` });
  }
  await db.query(
    `UPDATE stores SET payout_provider = 'paystack', payout_subaccount_code = $1, payout_bank_code = $2, payout_bank_name = $3,
       payout_account_last4 = $4, payout_account_name = $5, payout_connected_at = now(), online_payments_enabled = true
     WHERE id = $6`,
    [sub.code, String(bankCode), bankName || sub.bankName || null, String(accountNumber).slice(-4), resolved.accountName, storeId]
  );
  logActivity(req, { storeId, action: 'store.payouts_connected', entityType: 'store', entityId: storeId, details: { bank: bankName, last4: String(accountNumber).slice(-4) } });
  return getPayouts(req, res);
}

// PATCH /api/stores/:storeId/payouts { onlinePaymentsEnabled?, payOnDeliveryEnabled? }
async function updatePaymentOptions(req, res) {
  const { storeId } = req.params;
  const { onlinePaymentsEnabled, payOnDeliveryEnabled, transferEnabled, transfer } = req.body || {};
  const { rows } = await db.query(`SELECT payout_subaccount_code, online_payments_enabled, pay_on_delivery_enabled, transfer_enabled,
    transfer_bank_name, transfer_account_number, transfer_account_name, transfer_note, transfer_bank_code, transfer_verified_at FROM stores WHERE id = $1`, [storeId]);
  const cur = rows[0];
  const online = onlinePaymentsEnabled === undefined ? cur.online_payments_enabled : !!onlinePaymentsEnabled;
  const pod = payOnDeliveryEnabled === undefined ? cur.pay_on_delivery_enabled : !!payOnDeliveryEnabled;
  const tr = transferEnabled === undefined ? cur.transfer_enabled : !!transferEnabled;
  // Bank-transfer details the shopper will see (the store's own account).
  const clip = (v, n) => (v === undefined ? undefined : (String(v || '').trim().slice(0, n) || null));
  const t = transfer || {};
  const bank = clip(t.bankName, 120) ?? cur.transfer_bank_name;
  const acct = (t.accountNumber === undefined ? cur.transfer_account_number : String(t.accountNumber || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 40)) || null;
  let acctName = clip(t.accountName, 160) ?? cur.transfer_account_name;
  const note = t.note === undefined ? cur.transfer_note : clip(t.note, 300);
  // A new account number or bank is checked with the bank: the name shoppers see is the bank's, not what was typed.
  const bankCode = t.bankCode === undefined ? cur.transfer_bank_code : (String(t.bankCode || '').trim() || null);
  const changed = (acct || null) !== (cur.transfer_account_number || null) || (bankCode || null) !== (cur.transfer_bank_code || null);
  let verifiedAt = changed ? null : cur.transfer_verified_at;
  if (changed && acct && paystack.isConfigured) {
    if (!bankCode) return res.status(400).json({ error: 'Choose your bank from the list so the account can be checked', code: 'BANK_REQUIRED' });
    if (!/^\d{10}$/.test(acct)) return res.status(400).json({ error: 'A Nigerian account number has 10 digits' });
    try { acctName = (await paystack.resolveAccount(acct, bankCode)).accountName; } catch (err) { return accountCheckError(res, err); }
    verifiedAt = new Date();
  }
  // With the payment gateway set up, transfers are offered only to a checked account.
  if (transferEnabled === true && paystack.isConfigured && !verifiedAt) return res.status(400).json({ error: 'Check the account with your bank first (choose the bank, enter the number, press Check)', code: 'TRANSFER_NOT_VERIFIED' });
  if (online && !cur.payout_subaccount_code) return res.status(400).json({ error: 'Link a bank account before turning on online payments' });
  if (tr && !(bank && acct && acctName)) return res.status(400).json({ error: 'Enter the bank, account number and account name for transfers' });
  if (!online && !pod && !tr) return res.status(400).json({ error: 'Keep at least one way for customers to pay' });
  await db.query(`UPDATE stores SET online_payments_enabled = $1, pay_on_delivery_enabled = $2, transfer_enabled = $3,
    transfer_bank_name = $4, transfer_account_number = $5, transfer_account_name = $6, transfer_note = $7, transfer_bank_code = $9, transfer_verified_at = $10 WHERE id = $8`,
  [online, pod, tr, bank, acct, acctName, note, storeId, bankCode, verifiedAt]);
  logActivity(req, { storeId, action: 'store.payment_options_changed', entityType: 'store', entityId: storeId, details: { online, payOnDelivery: pod, transfer: tr } });
  return getPayouts(req, res);
}

// ---------------- shopper ----------------

/** What a storefront may offer: used by the public store info endpoint. */
async function paymentOptionsFor(storeId) {
  const { rows } = await db.query(
    `SELECT payout_subaccount_code, online_payments_enabled, pay_on_delivery_enabled, transfer_enabled,
            transfer_bank_name, transfer_account_number, transfer_account_name, transfer_note, transfer_verified_at FROM stores WHERE id = $1`, [storeId]
  );
  const s = rows[0] || {};
  const currency = await storeCurrency(storeId);
  const online = !!(s.online_payments_enabled && s.payout_subaccount_code && paystack.isConfigured && paystack.SUPPORTED_CURRENCIES.includes(currency));
  // Over the platform's balance limit → pay-on-delivery pauses until the
  // store settles (Bolt-style). Online keeps working and nets the debt.
  const blocked = await settlements.cashBlocked(db, storeId);
  // Shoppers only see transfer details the bank has confirmed (when the payment gateway is set up).
  const transfer = s.transfer_enabled && s.transfer_account_number && (s.transfer_verified_at || !paystack.isConfigured)
    ? { verified: !!s.transfer_verified_at, bankName: s.transfer_bank_name, accountNumber: s.transfer_account_number, accountName: s.transfer_account_name, note: s.transfer_note } : null;
  const payOnDelivery = !blocked && (s.pay_on_delivery_enabled !== false || (!online && !transfer));
  return { online, payOnDelivery, transfer, cashPausedForBalance: blocked };
}

// POST /api/marketplace/orders/:token/pay  { email? } → { authorizationUrl }
async function startOrderPayment(req, res) {
  const { rows } = await db.query(
    `SELECT mo.*, s.payout_subaccount_code, s.online_payments_enabled, s.name AS store_name
     FROM marketplace_orders mo JOIN stores s ON s.id = mo.store_id WHERE mo.tracking_token = $1`,
    [req.params.token]
  );
  const order = rows[0];
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.payment_status === 'paid') return res.status(400).json({ error: 'This order is already paid' });
  if (order.status === 'cancelled') return res.status(400).json({ error: 'This order was cancelled' });
  if (!order.online_payments_enabled || !order.payout_subaccount_code) return res.status(400).json({ error: 'This store does not take online payments' });
  const currency = await storeCurrency(order.store_id);
  if (gatewayUnavailable(res, currency)) return undefined;

  let email = req.body?.email || order.guest_email;
  if (!email && order.customer_id) {
    const { rows: c } = await db.query('SELECT email FROM customers WHERE id = $1', [order.customer_id]).catch(() => ({ rows: [] }));
    email = c[0]?.email;
  }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'An email address is needed for the payment receipt', code: 'EMAIL_REQUIRED' });

  const reference = `SS-${order.id.slice(0, 8)}-${crypto.randomBytes(5).toString('hex')}`.toUpperCase();
  // Platform commission + (capped) recovery of what the store owes; the rest settles to the store.
  const split = await settlements.planOnlineSplit(db, order);
  let init;
  try {
    init = await paystack.initializeSplitTransaction({
      email, amount: Number(order.total), currency, reference,
      callbackUrl: `${frontendBase()}/track/${order.tracking_token}`,
      subaccount: order.payout_subaccount_code,
      transactionCharge: split.commission + split.recovery,
      metadata: { kind: 'marketplace_order', order_id: order.id, store_id: order.store_id },
    });
  } catch (err) {
    return res.status(502).json({ error: `Could not start the payment: ${err.message}` });
  }
  await db.query('INSERT INTO marketplace_payment_attempts (reference, order_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [reference, order.id]).catch(() => {});
  await db.query(
    `UPDATE marketplace_orders SET payment_method = 'online', payment_status = 'pending', payment_reference = $1, currency = $2,
       guest_email = COALESCE(guest_email, $3), commission_pct = $5, commission_amount = $6, debt_recovery = $7 WHERE id = $4`,
    [reference, currency, order.customer_id ? null : email, order.id, split.commissionPct, split.commission, split.recovery]
  );
  return res.json({ authorizationUrl: init.authorizationUrl, reference });
}

/**
 * Verifies a reference with Paystack and, if it really paid THIS order to THIS store, marks it paid. Idempotent.
 * The reference may be any checkout started for the order (the shopper can tap "Pay now" twice), or, with
 * orderId, one Paystack itself says was for this order.
 */
async function confirmOrderPayment(reference, orderId) {
  const q = `SELECT mo.*, s.payout_subaccount_code FROM marketplace_orders mo JOIN stores s ON s.id = mo.store_id`;
  let { rows } = await db.query(`${q} WHERE mo.payment_reference = $1`, [reference]);
  if (!rows[0]) ({ rows } = await db.query(`${q} JOIN marketplace_payment_attempts a ON a.order_id = mo.id WHERE a.reference = $1`, [reference]).catch(() => ({ rows: [] })));
  if (!rows[0] && orderId) ({ rows } = await db.query(`${q} WHERE mo.id = $1`, [orderId]));
  const order = rows[0];
  if (!order) return { ok: false, reason: 'unknown_reference' };
  if (['paid', 'refund_due', 'refunded'].includes(order.payment_status)) return { ok: true, order };
  const v = await paystack.verifySplitTransaction(reference);
  // Found only through Paystack's own record: it must say it was for this order.
  const known = order.payment_reference === reference
    || (await db.query('SELECT 1 FROM marketplace_payment_attempts WHERE reference = $1 AND order_id = $2', [reference, order.id]).catch(() => ({ rows: [] }))).rows.length > 0;
  if (!known && v.metadata?.order_id !== order.id) return { ok: false, reason: 'unknown_reference' };
  if (!v.success) {
    if (['failed', 'abandoned', 'reversed'].includes(v.status)) {
      await db.query(`UPDATE marketplace_orders SET payment_status = 'failed' WHERE id = $1 AND payment_status <> 'paid'`, [order.id]);
    }
    return { ok: false, reason: v.status || 'not_successful' };
  }
  const expected = Math.round(Number(order.total) * 100);
  if (Math.round(v.amount * 100) !== expected || (order.currency && v.currency !== order.currency)) return { ok: false, reason: 'amount_mismatch' };
  if (v.subaccountCode && v.subaccountCode !== order.payout_subaccount_code) return { ok: false, reason: 'wrong_destination' };
  const { rows: upd } = await db.query(
    `UPDATE marketplace_orders SET payment_status = 'paid', paid_at = COALESCE($1::timestamptz, now()), amount_paid = $2, currency = $3,
       payment_method = 'online', payment_reference = $5
     WHERE id = $4 AND payment_status NOT IN ('paid', 'refund_due', 'refunded') RETURNING *`,
    [v.paidAt, v.amount, v.currency, order.id, reference]
  );
  const paid = upd[0] || order;
  if (upd[0]) await settlements.recordOnlinePaid(db, paid);
  if (upd[0] && paid.status === 'cancelled') {
    // Paid after the store cancelled: the store must refund; the platform returns its commission.
    await db.query(`UPDATE marketplace_orders SET payment_status = 'refund_due' WHERE id = $1`, [paid.id]);
    if (Number(paid.commission_amount) > 0) {
      await db.query(
        `INSERT INTO store_ledger (store_id, type, amount, order_total, commission, marketplace_order_id, note)
         VALUES ($1,'adjustment',$2,$3,$4,$5,'Commission returned: order cancelled') ON CONFLICT DO NOTHING`,
        [paid.store_id, -Number(paid.commission_amount), paid.total, paid.commission_amount, paid.id]
      );
    }
    paid.payment_status = 'refund_due';
  }
  try { emitToStore(order.store_id, 'marketplace:order_paid', { id: order.id }); } catch { /* best-effort */ }
  return { ok: true, order: paid };
}

// POST /api/marketplace/orders/:token/verify { reference } — called by the tracking page after Paystack redirects back.
async function verifyOrderPayment(req, res) {
  const { rows } = await db.query('SELECT id, payment_reference, payment_status FROM marketplace_orders WHERE tracking_token = $1', [req.params.token]);
  if (!rows[0]) return res.status(404).json({ error: 'Order not found' });
  if (rows[0].payment_status === 'paid') return res.json({ paid: true });
  const { rows: tries } = await db.query('SELECT reference FROM marketplace_payment_attempts WHERE order_id = $1 ORDER BY created_at DESC LIMIT 10', [rows[0].id]).catch(() => ({ rows: [] }));
  const refs = [...new Set([req.body?.reference, rows[0].payment_reference, ...tries.map((x) => x.reference)].filter(Boolean))];
  if (!refs.length) return res.status(404).json({ error: 'No payment started for this order' });
  try {
    // Any checkout started for this order counts (the shopper may have tapped "Pay now" more than once).
    let last = { ok: false, reason: 'not_found' };
    for (const ref of refs) {
      last = await confirmOrderPayment(ref, rows[0].id).catch((e) => { if (ref === refs[refs.length - 1]) throw e; return { ok: false, reason: 'error' }; });
      if (last.ok) break;
    }
    return res.json({ paid: last.ok, reason: last.ok ? undefined : last.reason });
  } catch (err) {
    return res.status(502).json({ error: 'Could not reach the payment provider. Please refresh in a moment.' });
  }
}

/**
 * Safety net: confirm storefront payments whose webhook / return check was missed. Checks Paystack's list of
 * recent successful payments, then each still-waiting online order (last 3 days) against its checkouts.
 */
async function reconcilePendingPayments() {
  if (!paystack.isConfigured) return { confirmed: 0 };
  let confirmed = 0;
  const { rows: pending } = await db.query(
    `SELECT id FROM marketplace_orders WHERE payment_status IN ('pending', 'failed', 'unpaid') AND payment_method = 'online'
       AND status <> 'cancelled' AND created_at > now() - interval '3 days' LIMIT 50`
  ).catch(() => ({ rows: [] }));
  const ids = new Set(pending.map((o) => o.id));
  try {
    const txs = await paystack.listSuccessfulTransactions(new Date(Date.now() - 3 * 864e5).toISOString());
    for (const t of txs) {
      if (t.metadata?.kind !== 'marketplace_order' || !t.metadata.order_id) continue;
      const r = await confirmOrderPayment(t.reference, t.metadata.order_id).catch(() => ({ ok: false }));
      if (r.ok && ids.delete(t.metadata.order_id)) confirmed += 1;
    }
  } catch { /* Paystack list unavailable: the per-order check below still runs */ }
  for (const id of ids) {
    const { rows: tries } = await db.query('SELECT reference FROM marketplace_payment_attempts WHERE order_id = $1 ORDER BY created_at DESC LIMIT 5', [id]).catch(() => ({ rows: [] }));
    for (const { reference } of tries) {
      const r = await confirmOrderPayment(reference, id).catch(() => ({ ok: false }));
      if (r.ok) { confirmed += 1; break; }
    }
  }
  return { confirmed };
}
function startPaymentReconcileJob(intervalMs = 5 * 60 * 1000) {
  if (process.env.NODE_ENV === 'test') return () => {};
  const run = () => reconcilePendingPayments().catch((e) => console.error('Payment reconcile failed:', e.message));
  const first = setTimeout(run, 30 * 1000);
  const interval = setInterval(run, intervalMs);
  return () => { clearTimeout(first); clearInterval(interval); };
}

module.exports = {
  reconcilePendingPayments, startPaymentReconcileJob,
  getPayouts, listBanks, resolveAccount, connectPayouts, updatePaymentOptions,
  paymentOptionsFor, startOrderPayment, confirmOrderPayment, verifyOrderPayment,
};
