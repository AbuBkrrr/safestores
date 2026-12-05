// Job changes shared by the app screens and the owner's WhatsApp commands.
// Price rules: anyone working on a job can put lines on it, but only the owner
// sets or changes prices; reception sends the priced quote to the customer and
// can give a discount up to the owner's limit.
const { db, now, audit } = require('./db');
const { S, fail, event, touch, total, notify, emailCustomer, approveUrl } = require('./lib');

const STATUSES = ['received', 'diagnosing', 'awaiting_approval', 'approved', 'in_progress', 'quality_check', 'ready', 'released', 'cancelled'];
const roleOf = (userId) => db.prepare('SELECT role FROM users WHERE id = ?').get(userId)?.role;
const maxDiscount = () => Math.min(100, Math.max(0, Number(db.prepare("SELECT value FROM settings WHERE key = 'max_discount_pct'").get()?.value) || 0));
const unpriced = (jobId) => db.prepare('SELECT COUNT(*) AS n FROM job_items WHERE job_id = ? AND unit_price <= 0').get(jobId).n;

/** Owner only: change a line (price, quantity, wording, kind). */
function editItem(itemId, b, userId) {
  const it = db.prepare('SELECT i.*, j.status, j.number FROM job_items i JOIN jobs j ON j.id = i.job_id WHERE i.id = ?').get(itemId);
  if (!it) throw fail(404, 'Line not found');
  if (roleOf(userId) !== 'owner') throw fail(403, 'Only the owner sets prices and edits the bill');
  const v = {
    description: b.description !== undefined ? S(b.description, 300) : it.description,
    qty: b.qty !== undefined ? Number(b.qty) : it.qty,
    unit_price: b.unit_price !== undefined ? Number(b.unit_price) : it.unit_price,
    kind: ['labour', 'part', 'other'].includes(b.kind) ? b.kind : it.kind,
  };
  if (!v.description || !(v.qty > 0) || !(v.unit_price >= 0)) throw fail(400, 'Description, quantity and price are needed');
  db.prepare('UPDATE job_items SET description = ?, qty = ?, unit_price = ?, kind = ? WHERE id = ?').run(v.description, v.qty, v.unit_price, v.kind, itemId);
  if (v.unit_price !== it.unit_price) event(it.job_id, 'priced', `${v.description}: ${v.unit_price.toLocaleString('en-NG')} each`, userId);
  if (v.qty !== it.qty) require('./stock').resizeHold?.(itemId, v.qty);
  touch(it.job_id);
  if (it.unit_price <= 0 && v.unit_price > 0 && !unpriced(it.job_id)) notify({ roles: ['receptionist'], except: userId }, it.job_id, `${it.number} is fully priced: send the quote to the customer`);
  return total(it.job_id);
}

/** Owner / reception: discount in % of the bill. Reception is limited to the owner's maximum. */
function setDiscount(jobId, pct, userId) {
  const j = db.prepare('SELECT id, number, status, discount_pct FROM jobs WHERE id = ?').get(jobId);
  if (!j) throw fail(404, 'Job not found');
  const role = roleOf(userId);
  if (!['owner', 'receptionist'].includes(role)) throw fail(403, 'Only reception or the owner gives discounts');
  if (['released', 'cancelled'].includes(j.status)) throw fail(400, 'This job is closed');
  const p = Math.round(Number(pct) * 100) / 100;
  if (!(p >= 0 && p <= 100)) throw fail(400, 'Discount is a percentage from 0 to 100');
  const max = maxDiscount();
  if (role !== 'owner' && p > max) throw fail(400, max ? `The most discount you can give is ${max}% (set by the owner)` : 'Discounts are switched off: the owner sets the maximum in Settings');
  db.prepare('UPDATE jobs SET discount_pct = ?, updated_at = ? WHERE id = ?').run(p, now(), j.id);
  event(j.id, 'discount', p ? `Discount ${p}%` : 'Discount removed', userId);
  audit(userId, 'job.discount', 'job', j.id, `${p}%`);
  return total(j.id);
}

/** Move a job to its next step (the screen / WhatsApp has already checked the role). */
async function setStatus(jobId, status, userId, { note, approved_by } = {}) {
  const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId);
  if (!j) throw fail(404, 'Job not found');
  if (!STATUSES.includes(status) || status === 'released') throw fail(400, status === 'released' ? 'Use “Release vehicle” (it checks the release code and payment)' : 'Unknown status');
  const role = roleOf(userId);
  if (['released', 'cancelled'].includes(j.status) && role !== 'owner') throw fail(400, 'This job is closed; only the owner can reopen it');
  // Reception sends the quote and records the customer's answer; technicians move the work along.
  const who = ['approved', 'cancelled', 'awaiting_approval'].includes(status) ? ['owner', 'receptionist'] : ['owner', 'technician'];
  if (!who.includes(role)) throw fail(403, status === 'awaiting_approval' ? 'Reception sends the quote to the customer. Press “Quote is ready” to tell them.' : 'Your role cannot make this change');
  if (status === 'approved' && !['received', 'diagnosing', 'awaiting_approval'].includes(j.status) && role !== 'owner') throw fail(400, 'Only a quote can be approved');
  if (['awaiting_approval', 'approved'].includes(status)) { // the customer can only agree to a complete, priced quote
    if (!db.prepare('SELECT 1 FROM job_items WHERE job_id = ?').get(j.id)) throw fail(400, 'The quote has no lines yet');
    const n = unpriced(j.id);
    if (n) throw fail(400, `${n} line${n > 1 ? 's have' : ' has'} no price yet: the owner sets the prices first`);
  }
  // Staff approving for the customer (at the counter, by phone…): say how, and who recorded it.
  const how = status === 'approved' ? `${S(approved_by, 120) || 'in person'}${userId ? `, recorded by ${db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name || 'staff'}` : ''}` : null;
  const extra = status === 'approved' ? ', approved_at = ?, approved_by = ?' : status === 'ready' ? ', ready_at = ?' : '';
  const vals = status === 'approved' ? [now(), how] : status === 'ready' ? [now()] : [];
  db.prepare(`UPDATE jobs SET status = ?${extra}, updated_at = ? WHERE id = ?`).run(status, ...vals, now(), j.id);
  if (status === 'cancelled') require('./stock').releaseHolds({ jobId: j.id }); // reserved parts go back to free stock
  event(j.id, status, S(note, 2000) || (status === 'approved' ? `Approved for the customer (${how})` : null), userId);
  let told = '';
  if (status === 'awaiting_approval') {
    const mailed = await emailCustomer(j.id, 'quote', { approve_url: approveUrl(j.id) });
    told = [mailed.sent && 'emailed', mailed.whatsapp && 'sent on WhatsApp'].filter(Boolean).join(' and ');
    notify({ roles: ['receptionist', 'owner'], except: userId }, j.id, `Quote sent for ${j.number}: ${told ? `${told} to the customer to approve` : 'call the customer for approval'}`);
  }
  if (status === 'approved') notify({ users: [j.technician_id], roles: j.technician_id ? [] : ['technician'], except: userId }, j.id, `${j.number} approved by the customer: start work`);
  if (status === 'ready') { notify({ roles: ['storekeeper', 'receptionist', 'owner'], except: userId }, j.id, `Job done: ${j.number} is ready for pickup`); emailCustomer(j.id, 'ready'); }
  return { told };
}

module.exports = { STATUSES, editItem, setDiscount, setStatus, maxDiscount, unpriced };
