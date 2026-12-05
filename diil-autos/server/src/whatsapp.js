// WhatsApp Business (Meta WhatsApp Cloud API). The owner links the business number
// once (Settings → WhatsApp); the app then
//  • sends customers their quote (with the Approve link) and "ready for pickup" messages,
//  • copies important alerts to the owner's own WhatsApp,
//  • lets the owner run the shop by messaging the business number (jobs, prices, discounts, quotes…),
//  • passes customers' WhatsApp messages to reception as in-app alerts.
// The access token stays on the server: it is never sent back to any screen.
const crypto = require('crypto');
const express = require('express');
const { db, now, audit } = require('./db');

const GRAPH = process.env.WHATSAPP_GRAPH_URL || 'https://graph.facebook.com/v21.0';
const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
const set = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v == null ? '' : String(v));
const cfg = () => ({ phoneId: get('wa_phone_id'), token: get('wa_token'), appSecret: get('wa_app_secret'), verifyToken: get('wa_verify_token'),
  template: get('wa_template'), lang: get('wa_template_lang') || 'en', notifyOwner: get('wa_notify_owner') !== '0', number: get('wa_display_number') });
const linked = () => { const c = cfg(); return !!(c.phoneId && c.token); };

/** Nigerian numbers in any common form → 234XXXXXXXXXX (digits only). */
function intl(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = `234${d.slice(1)}`;
  if (d.length === 10 && /^[789]/.test(d)) d = `234${d}`;
  return d.length >= 10 && d.length <= 15 ? d : '';
}

/** What the owner sees on the settings page (never the token). */
function status() {
  const c = cfg();
  return { linked: linked(), phone_id: c.phoneId, number: c.number, template: c.template, template_lang: c.lang, notify_owner: c.notifyOwner,
    verify_token: c.verifyToken, has_app_secret: !!c.appSecret, webhook_path: '/api/whatsapp/webhook' };
}

async function call(body) {
  const c = cfg();
  const r = await fetch(`${GRAPH}/${encodeURIComponent(c.phoneId)}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(out?.error?.message || `WhatsApp refused the message (${r.status})`), { status: 502 });
  return out;
}

/**
 * Send a message. WhatsApp only lets a business start a conversation with an approved
 * template; free text works within 24 hours of the person's last message. With a template
 * set, it is used ({{1}} = the message, on one line); without one, plain text is sent.
 */
async function send(to, text, { plain } = {}) {
  const num = intl(to);
  if (!linked() || !num || !text) return { sent: false, reason: !linked() ? 'WhatsApp is not linked' : 'No valid phone number' };
  const c = cfg();
  const body = c.template && !plain
    ? { to: num, type: 'template', template: { name: c.template, language: { code: c.lang }, components: [{ type: 'body', parameters: [{ type: 'text', text: String(text).replace(/\s*\n+\s*/g, ' · ').replace(/\s{4,}/g, '   ').slice(0, 1000) }] }] } }
    : { to: num, type: 'text', text: { body: String(text).slice(0, 4000), preview_url: true } };
  const out = await call(body);
  return { sent: true, to: num, id: out?.messages?.[0]?.id };
}
/** Fire and forget (alerts must never break the action that caused them). */
const sendQuiet = (to, text, opts) => send(to, text, opts).catch((e) => console.warn('WhatsApp:', e.message));

/** Copy an alert to the owners' WhatsApp (if they asked for it). */
function toOwners(userIds, text) {
  if (!linked() || !cfg().notifyOwner) return;
  const ids = [...userIds];
  if (!ids.length) return;
  const owners = db.prepare(`SELECT phone FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  for (const o of owners) if (o.phone) sendQuiet(o.phone, `DiiL Autos: ${text}`);
}

// ---------------- the owner runs the shop from WhatsApp ----------------
const money = (n) => `₦${Math.round(Number(n) || 0).toLocaleString('en-NG')}`;
const jobNo = (s) => { const m = String(s || '').toUpperCase().match(/DA-?(W?)(\d{1,6})\b/); return m ? `DA-${m[1]}${m[2].padStart(6, '0')}` : null; };
const HELP = [
  '*DiiL Autos* — what you can send:',
  '• *today* — check-ins, cars out, takings',
  '• *open* — jobs in the workshop',
  '• *owing* — jobs with unpaid balances',
  '• *DA-123* — one job: status, lines, balance',
  '• *price DA-123 2 15000* — set the price of line 2',
  '• *discount DA-123 10* — 10% off the job',
  '• *send DA-123* — send the quote to the customer',
  '• *approve DA-123* — record the customer’s approval',
  '• *help* — this list',
].join('\n');

function jobText(j, { total }) {
  const t = total(j.id);
  const items = db.prepare('SELECT description, qty, unit_price FROM job_items WHERE job_id = ? ORDER BY created_at').all(j.id);
  return [`*${j.number}* · ${j.status.replace(/_/g, ' ')}`, `${[j.make, j.model, j.year].filter(Boolean).join(' ') || j.device_type || ''} ${j.plate || ''}`.trim(), `Customer: ${j.customer_name} ${j.customer_phone || ''}`,
    ...items.map((i, n) => `${n + 1}. ${i.description} × ${i.qty}: ${i.unit_price > 0 ? money(i.qty * i.unit_price) : '⚠ no price'}`),
    t.discount_pct ? `Discount ${t.discount_pct}%: -${money(t.discount)}` : null, `Total ${money(t.total)} · Paid ${money(t.paid)} · *Balance ${money(t.balance)}*`].filter(Boolean).join('\n');
}

/** Answer one message from the owner. Returns the reply text. */
async function command(owner, text) {
  const lib = require('./lib'); const jobs = require('./jobActions');
  const words = String(text || '').trim().split(/\s+/); const cmd = (words[0] || '').toLowerCase();
  const day = now().slice(0, 10);
  const find = (w) => { const n = jobNo(w); return n && db.prepare(`SELECT j.*, c.name AS customer_name, c.phone AS customer_phone, v.make, v.model, v.year, v.plate, v.device_type
    FROM jobs j JOIN customers c ON c.id = j.customer_id JOIN vehicles v ON v.id = j.vehicle_id WHERE j.number = ?`).get(n); };
  try {
    if (!cmd || ['help', 'menu', 'hi', 'hello', '?'].includes(cmd)) return HELP;
    if (cmd === 'today') {
      const n = (sql) => db.prepare(sql).get(day).n;
      return [`*Today ${day}*`, `Checked in: ${n('SELECT COUNT(*) AS n FROM jobs WHERE substr(created_at,1,10) = ?')}`, `Handed back: ${n('SELECT COUNT(*) AS n FROM jobs WHERE substr(released_at,1,10) = ?')}`,
        `Job payments: ${money(n('SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE substr(created_at,1,10) = ?'))}`,
        `Counter sales paid: ${money(n('SELECT COALESCE(SUM(amount),0) AS n FROM sale_payments WHERE substr(created_at,1,10) = ?'))}`].join('\n');
    }
    if (cmd === 'open') {
      const rows = db.prepare("SELECT number, status FROM jobs WHERE status NOT IN ('released','cancelled') ORDER BY updated_at DESC LIMIT 30").all();
      return rows.length ? [`*Open jobs (${rows.length})*`, ...rows.map((r) => `${r.number} · ${r.status.replace(/_/g, ' ')}`)].join('\n') : 'No open jobs.';
    }
    if (cmd === 'owing') {
      const rows = db.prepare("SELECT id, number FROM jobs WHERE status <> 'cancelled' ORDER BY updated_at DESC LIMIT 400").all()
        .map((r) => ({ ...r, b: lib.total(r.id).balance })).filter((r) => r.b > 0.009).slice(0, 30);
      return rows.length ? ['*Unpaid balances*', ...rows.map((r) => `${r.number}: ${money(r.b)}`)].join('\n') : 'Nothing owing. 👍';
    }
    if (cmd === 'price') {
      const j = find(words[1]); const line = parseInt(words[2], 10); const price = Number(String(words[3] || '').replace(/[^\d.]/g, ''));
      if (!j || !(line > 0) || !(price >= 0) || words[3] == null) return 'Send: price DA-123 <line number> <amount>, e.g. price DA-123 2 15000';
      const it = db.prepare('SELECT id FROM job_items WHERE job_id = ? ORDER BY created_at LIMIT 1 OFFSET ?').get(j.id, line - 1);
      if (!it) return `${j.number} has no line ${line}. Send ${j.number} to see its lines.`;
      jobs.editItem(it.id, { unit_price: price }, owner);
      return `Line ${line} priced.\n\n${jobText(j, lib)}`;
    }
    if (cmd === 'discount') {
      const j = find(words[1]); const pct = Number(String(words[2] || '').replace(/[^\d.]/g, ''));
      if (!j || words[2] == null) return 'Send: discount DA-123 10  (for 10%)';
      jobs.setDiscount(j.id, pct, owner);
      return `Discount saved.\n\n${jobText(j, lib)}`;
    }
    if (cmd === 'send' || cmd === 'quote') {
      const j = find(words[1]); if (!j) return 'Send: send DA-123';
      const out = await jobs.setStatus(j.id, 'awaiting_approval', owner, {});
      return `Quote for ${j.number} sent${out.told ? ` (${out.told})` : ''}.`;
    }
    if (cmd === 'approve' || cmd === 'approved') {
      const j = find(words[1]); if (!j) return 'Send: approve DA-123';
      await jobs.setStatus(j.id, 'approved', owner, { approved_by: 'owner on WhatsApp' });
      return `${j.number} approved. The technician has been told to start.`;
    }
    const j = find(cmd);
    if (j) return jobText(j, lib);
    return `I didn't understand that.\n\n${HELP}`;
  } catch (e) { return `⚠ ${e.message}`; }
}

// ---------------- webhook (Meta calls this) ----------------
const r = express.Router();
r.get('/webhook', (req, res) => {
  const c = cfg();
  if (req.query['hub.mode'] === 'subscribe' && c.verifyToken && req.query['hub.verify_token'] === c.verifyToken) return res.type('text').send(String(req.query['hub.challenge'] || ''));
  res.sendStatus(403);
});
r.post('/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const c = cfg();
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  // Only Meta can call this: the body must be signed with the app secret.
  const sig = String(req.get('x-hub-signature-256') || '');
  const want = `sha256=${crypto.createHmac('sha256', c.appSecret || crypto.randomBytes(16)).update(raw).digest('hex')}`;
  if (!c.appSecret || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.sendStatus(401);
  res.sendStatus(200); // answer Meta at once; work after
  let body; try { body = JSON.parse(raw.toString('utf8')); } catch { return; }
  for (const entry of body.entry || []) for (const ch of entry.changes || []) {
    const v = ch.value || {};
    if (v.metadata?.phone_number_id && c.phoneId && v.metadata.phone_number_id !== c.phoneId) continue;
    for (const m of v.messages || []) await handle(m, v.contacts || []).catch((e) => console.warn('WhatsApp message:', e.message));
  }
});

async function handle(m, contacts) {
  const from = intl(m.from);
  const text = m.type === 'text' ? m.text?.body : m.type === 'button' ? m.button?.text : m.type === 'interactive' ? (m.interactive?.button_reply?.title || m.interactive?.list_reply?.title) : `[${m.type}]`;
  if (!from) return;
  const owner = db.prepare("SELECT id, name, phone FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL").all().find((u) => intl(u.phone) === from);
  if (owner) {
    const reply = await command(owner.id, text);
    audit(owner.id, 'whatsapp.command', 'whatsapp', null, String(text || '').slice(0, 200));
    return send(from, reply, { plain: true }); // the owner just wrote, so free text is allowed
  }
  // A customer (or anyone else): reception and the owner see it in the app.
  const cust = db.prepare('SELECT id, name, phone FROM customers').all().find((x) => intl(x.phone) === from);
  const name = cust?.name || contacts.find((k) => intl(k.wa_id) === from)?.profile?.name || `+${from}`;
  const job = cust && db.prepare("SELECT id FROM jobs WHERE customer_id = ? AND status NOT IN ('released','cancelled') ORDER BY updated_at DESC LIMIT 1").get(cust.id);
  require('./lib').notify({ roles: ['receptionist', 'owner'] }, job?.id || null, `WhatsApp from ${name}: ${String(text || '').slice(0, 300)}`);
}

module.exports = { router: r, send, sendQuiet, toOwners, status, linked, intl, set, command };
