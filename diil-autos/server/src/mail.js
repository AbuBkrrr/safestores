// Email: verification codes for staff and customers, and job cards, quotes,
// "ready for pickup" and invoices for customers whose address is confirmed.
// Set RESEND_API_KEY (Resend, over HTTPS) or SMTP_HOST, SMTP_PORT, SMTP_USER,
// SMTP_PASS, plus MAIL_FROM, in .env.
const nodemailer = require('nodemailer');

const outbox = []; // MAIL_TRANSPORT=memory (tests): mails are kept here instead of sent
const memory = process.env.MAIL_TRANSPORT === 'memory';
const resendKey = () => (process.env.RESEND_API_KEY || '').trim();
const enabled = () => memory || !!resendKey() || !!process.env.SMTP_HOST;
let transport;
function tx() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT || 587);
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
  }
  return transport;
}
const FROM = () => process.env.MAIL_FROM || `DiiL Autos <${process.env.SMTP_USER || 'no-reply@diilautos.com.ng'}>`;

async function send(to, subject, html, text) {
  if (!enabled()) throw Object.assign(new Error('Email is not set up on the server yet (RESEND_API_KEY or SMTP settings in .env)'), { status: 503 });
  if (memory) { outbox.push({ to, subject, html, text }); return { ok: true }; }
  if (resendKey()) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${resendKey()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM(), to: [to], subject, html, text: text || undefined }),
    });
    if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(`Resend: ${d.message || r.status}`); }
    return { ok: true };
  }
  await tx().sendMail({ from: FROM(), to, subject, html, text: text || html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() });
  return { ok: true };
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const naira = (n) => `₦${Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
const wrap = (title, body) => `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Segoe UI,Arial,sans-serif;color:#0f172a">
<div style="max-width:560px;margin:0 auto;padding:20px">
<div style="background:#0b4fd6;color:#fff;border-radius:12px 12px 0 0;padding:16px 20px;font-size:20px;font-weight:700">DiiL <span style="font-weight:800">Autos</span></div>
<div style="background:#fff;border-radius:0 0 12px 12px;padding:20px">
<h2 style="margin:0 0 12px;font-size:18px">${esc(title)}</h2>${body}</div>
<p style="color:#64748b;font-size:12px;text-align:center;margin-top:12px">DiiL Autos · ${esc(process.env.PUBLIC_URL || 'diilautos.com.ng')}</p></div></body></html>`;

function codeMail(code) {
  return { subject: `Your DiiL Autos code: ${code}`, html: wrap('Confirm your email', `<p>Your confirmation code is:</p>
<p style="font-size:30px;font-weight:800;letter-spacing:6px;margin:8px 0 16px">${esc(code)}</p>
<p style="color:#64748b">It works for 15 minutes. If you did not ask for it, ignore this email.</p>`) };
}

const vehicleName = (j) => (j.kind === 'device' ? [j.device_type || 'Device', j.serial_number].filter(Boolean).join(' · ')
  : [j.make, j.model, j.year].filter(Boolean).join(' ') || 'Vehicle');

/** A customer email about a job. what: card | quote | ready | payment | invoice */
function jobMail(what, j) {
  const v = `${vehicleName(j)}${j.plate ? ` (${j.plate})` : ''}`;
  const items = (j.items || []).length ? `<table style="width:100%;border-collapse:collapse;margin:10px 0;font-size:14px">
<tr style="background:#f1f5f9"><th align="left" style="padding:6px">Item</th><th align="right" style="padding:6px">Qty</th><th align="right" style="padding:6px">Amount</th></tr>
${j.items.map((i) => `<tr><td style="padding:6px;border-top:1px solid #e2e8f0">${esc(i.description)}</td><td align="right" style="padding:6px;border-top:1px solid #e2e8f0">${i.qty}</td><td align="right" style="padding:6px;border-top:1px solid #e2e8f0">${naira(i.qty * i.unit_price)}</td></tr>`).join('')}
${j.discount ? `<tr><td colspan="2" style="padding:6px;border-top:1px solid #e2e8f0">Discount (${j.discount_pct}%)</td><td align="right" style="padding:6px;border-top:1px solid #e2e8f0">-${naira(j.discount)}</td></tr>` : ''}
<tr><td colspan="2" style="padding:6px;border-top:2px solid #0f172a"><b>Total</b></td><td align="right" style="padding:6px;border-top:2px solid #0f172a"><b>${naira(j.total)}</b></td></tr>
<tr><td colspan="2" style="padding:6px">Paid</td><td align="right" style="padding:6px">${naira(j.paid)}</td></tr>
<tr><td colspan="2" style="padding:6px"><b>Balance</b></td><td align="right" style="padding:6px"><b>${naira(j.balance)}</b></td></tr></table>` : '';
  const head = `<p>Hello ${esc(j.customer_name)},</p><p style="background:#f1f5f9;border-radius:8px;padding:10px 12px;margin:10px 0"><b>Job ${esc(j.number)}</b><br>${esc(v)}</p>`;
  const M = {
    card: [`Job card ${j.number}: we have received your ${j.kind === 'device' ? 'device' : 'car'}`, 'Job card',
      `${head}<p>We have received it${j.complaint ? ` for: <i>${esc(j.complaint)}</i>` : ''}.</p>
${j.promised_at ? `<p>Expected ready: <b>${esc(new Date(j.promised_at).toLocaleString('en-NG'))}</b></p>` : ''}
${j.items_left ? `<p>Items left in the car: ${esc(j.items_left)}</p>` : ''}
<p style="border:2px dashed #0b4fd6;border-radius:8px;padding:10px 12px">Release code: <b style="font-size:20px;letter-spacing:3px">${esc(j.release_code)}</b><br><span style="color:#64748b;font-size:13px">Keep this code. It is needed to collect your ${j.kind === 'device' ? 'device' : 'car'}.</span></p>
<p>We will email you when the quote is ready and when the work is done.</p>`],
    quote: [`Quote for job ${j.number}: please approve`, 'Your quote is ready', `${head}${j.diagnosis ? `<p><b>What we found:</b> ${esc(j.diagnosis)}</p>` : ''}${items}
${j.approve_url ? `<p style="text-align:center;margin:22px 0"><a href="${esc(j.approve_url)}" style="background:#16a34a;color:#fff;text-decoration:none;font-weight:700;padding:14px 26px;border-radius:10px;display:inline-block">✔ Review &amp; approve the quote</a></p>
<p style="color:#64748b;font-size:13px">Work starts as soon as you approve. You can also decline there, or call / WhatsApp us.</p>` : '<p>Please call or WhatsApp us to approve the work.</p>'}`],
    ready: [`Job ${j.number} is ready for pickup`, 'Ready for pickup ✅', `${head}<p>The work is done and your ${j.kind === 'device' ? 'device' : 'car'} is ready to collect.</p>${items}<p>Bring your release code${j.balance > 0 ? ` and the balance of <b>${naira(j.balance)}</b>` : ''}.</p>`],
    payment: [`Payment received for job ${j.number}`, 'Payment received', `${head}<p>Thank you. We have received <b>${naira(j.last_payment)}</b>.</p>${items}`],
    invoice: [`Invoice for job ${j.number}`, j.status === 'released' ? 'Invoice / receipt' : 'Invoice', `${head}${items}${j.status === 'released' ? `<p>Collected ${esc(new Date(j.released_at).toLocaleString('en-NG'))}${j.warranty_days ? ` · warranty ${j.warranty_days} days` : ''}. Thank you for choosing DiiL Autos.</p>` : ''}`],
  };
  const [subject, title, body] = M[what] || M.invoice;
  return { subject, html: wrap(title, body) };
}

module.exports = { send, enabled, outbox, codeMail, jobMail, vehicleName };
