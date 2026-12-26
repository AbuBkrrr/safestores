import { useState } from 'react';
import { get, write, post, postForm, sendNow } from '../api.js';
import { Err, Field, useData, PasswordInput } from './ui.jsx';

/** Owner: the most discount reception may give on a job (in %). */
export function DiscountLimit() {
  const { data, reload } = useData(() => get('/settings'), []);
  const [v, setV] = useState(null); const [err, setErr] = useState(null); const [ok, setOk] = useState(false);
  if (!data) return null;
  const val = v ?? String(data.max_discount_pct ?? 0);
  const save = async (e) => { e.preventDefault(); setErr(null); setOk(false); try { await write('PUT', '/settings/discount', { max_discount_pct: Number(val || 0) }); setOk(true); setV(null); reload(); } catch (x) { setErr(x); } };
  return (<form className="card" onSubmit={save}><h2 style={{ marginTop: 0 }}>🏷 Discounts</h2>
    <p className="small muted">The most discount reception can give on a job. You (the owner) can give any discount. 0 = reception can't give discounts.</p>
    <Err e={err} />{ok && <div className="ok">Saved.</div>}
    <div className="row"><input type="number" min="0" max="100" step="any" value={val} onChange={(e) => setV(e.target.value)} style={{ width: 110 }} /> <b>%</b>
      <button className="btn sm">Save</button></div>
  </form>);
}

/** Owner: the shop's phone number and address printed on every QR tag. */
export function TagContact({ onSaved }) {
  const { data, reload } = useData(() => get('/settings'), []);
  const [f, setF] = useState(null); const [err, setErr] = useState(null); const [ok, setOk] = useState(false);
  if (!data) return null;
  const v = f ?? { phone: data.tag_phone || '', address: data.tag_address || '', show: data.tag_show || [] };
  const SHOW = [['customer', 'Customer name'], ['customer_phone', 'Customer phone'], ['vehicle', 'Vehicle and plate'], ['status', 'Job status'], ['payment', 'Payment (paid in full / part paid / not paid)'], ['contact', 'Workshop phone and address']];
  const tick = (k, on) => setF({ ...v, show: on ? [...v.show, k] : v.show.filter((x) => x !== k) });
  const save = async (e) => { e.preventDefault(); setErr(null); setOk(false); try { await write('PUT', '/settings/tags', v); setOk(true); setF(null); reload(); onSaved?.(); } catch (x) { setErr(x); } };
  return (<form className="card" onSubmit={save}><h2 style={{ marginTop: 0 }}>🏷 Tag contact details</h2>
    <p className="small muted">Printed on every QR tag (label printer and paper), so anyone who finds a key or part can return it. Leave empty to leave them off.</p>
    <Err e={err} />{ok && <div className="ok">Saved.</div>}
    <div className="grid">
      <Field label="Phone number"><input value={v.phone} maxLength={40} inputMode="tel" placeholder="0803 000 0000" onChange={(e) => setF({ ...v, phone: e.target.value })} /></Field>
      <Field label="Address"><input value={v.address} maxLength={120} placeholder="12 Workshop Road, Kano" onChange={(e) => setF({ ...v, address: e.target.value })} /></Field>
    </div>
    <h3 style={{ margin: '12px 0 4px' }}>When someone scans a tag without signing in, show:</h3>
    <p className="small muted">The tag name and job number are always shown. Staff who sign in see the whole job.</p>
    {SHOW.map(([k, l]) => <label key={k} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '6px 0' }}><input type="checkbox" checked={v.show.includes(k)} onChange={(e) => tick(k, e.target.checked)} /> {l}</label>)}
    <button className="btn sm">Save</button>
  </form>);
}

/** Owner: link the shop's WhatsApp Business number (Meta WhatsApp Cloud API). */
export function WhatsAppLink() {
  const { data, reload } = useData(() => get('/settings/whatsapp'), []);
  const [f, setF] = useState({ phone_id: '', token: '', app_secret: '', number: '', template: '', template_lang: 'en' });
  const [err, setErr] = useState(null); const [msg, setMsg] = useState(null); const [busy, setBusy] = useState(false); const [open, setOpen] = useState(false);
  if (!data) return null;
  const run = async (fn, ok) => { setErr(null); setMsg(null); setBusy(true); try { await fn(); setMsg(ok); reload(); } catch (x) { setErr(x); } finally { setBusy(false); } };
  const save = (e) => { e.preventDefault(); run(async () => { await write('PUT', '/settings/whatsapp', Object.fromEntries(Object.entries(f).filter(([k, x]) => x !== '' || k === 'template'))); setF({ ...f, token: '', app_secret: '' }); setOpen(false); }, 'Saved. Now press “Send me a test message”.'); };
  const hook = `${window.location.origin}${data.webhook_path}`;
  const edit = () => { setF({ phone_id: data.phone_id || '', token: '', app_secret: '', number: data.number || '', template: data.template || '', template_lang: data.template_lang || 'en' }); setOpen(true); };
  return (<div className="card"><h2 style={{ marginTop: 0 }}>💬 WhatsApp Business</h2>
    <p className="small muted">Link the shop’s WhatsApp Business number. Customers then get their quote (with the Approve link) and “ready for pickup” on WhatsApp, your alerts come to your WhatsApp, and you can run the shop by messaging the business number from your own phone: <b>today</b>, <b>open</b>, <b>owing</b>, <b>DA-123</b>, <b>price DA-123 2 15000</b>, <b>discount DA-123 10</b>, <b>send DA-123</b>, <b>approve DA-123</b>. Customers’ WhatsApp messages appear as alerts for reception.</p>
    <Err e={err} />{msg && <div className="ok">{msg}</div>}
    {data.linked && !open && <>
      <p className="ok">✔ Linked{data.number ? ` to ${data.number}` : ''}.{data.template ? ` Messages start with the “${data.template}” template.` : ' No template set: customers get messages only within 24 hours of writing to you.'}</p>
      <label className="row" style={{ margin: '6px 0' }}><input type="checkbox" style={{ width: 'auto' }} checked={data.notify_owner} onChange={(e) => run(() => write('PUT', '/settings/whatsapp', { notify_owner: e.target.checked }), 'Saved.')} /> Copy my in-app alerts to my WhatsApp</label>
      <div className="row"><button className="btn sm" disabled={busy} onClick={() => run(() => post('/settings/whatsapp/test', {}), 'Test message sent to your WhatsApp.')}>Send me a test message</button>
        <button className="btn sm ghost" onClick={edit}>Change</button>
        <button className="btn sm ghost" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy} onClick={() => confirm('Unlink WhatsApp? Messages stop until you link it again.') && run(() => write('PUT', '/settings/whatsapp', { unlink: true }), 'Unlinked.')}>Unlink</button></div>
    </>}
    {!data.linked && !open && <button className="btn" onClick={edit}>Link WhatsApp Business</button>}
    {open && <form onSubmit={save}>
      <ol className="small" style={{ paddingLeft: 18 }}>
        <li>In Meta for Developers (developers.facebook.com) create a <b>Business</b> app and add <b>WhatsApp</b>. Add your business phone number.</li>
        <li>From <b>WhatsApp → API Setup</b> copy the <b>Phone number ID</b>. In Business Settings → System users, make a <b>permanent access token</b> with whatsapp_business_messaging permission.</li>
        <li>From <b>App settings → Basic</b> copy the <b>App secret</b>.</li>
        <li>In <b>WhatsApp → Configuration → Webhook</b> enter the callback URL <code style={{ userSelect: 'all' }}>{hook}</code> and the verify token <code style={{ userSelect: 'all' }}>{data.verify_token || '(shown after you save once)'}</code>, then subscribe to <b>messages</b>.</li>
        <li>Optional: create a <b>Utility</b> message template (e.g. <code>diil_update</code>) whose body is just <code>{'{{1}}'}</code>, so the app can message customers who haven’t written to you in the last 24 hours.</li>
        <li>Make sure your own phone number is on your staff record: that is the number the app takes orders from.</li>
      </ol>
      <div className="grid">
        <Field label="Phone number ID"><input value={f.phone_id} onChange={(e) => setF({ ...f, phone_id: e.target.value.replace(/\D/g, '') })} inputMode="numeric" required={!data.linked} /></Field>
        <Field label="Business WhatsApp number (shown on screens)"><input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="+234 …" /></Field>
        <Field label={data.linked ? 'Access token (leave empty to keep)' : 'Access token'}><PasswordInput value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} required={!data.linked} autoComplete="off" /></Field>
        <Field label={data.has_app_secret ? 'App secret (leave empty to keep)' : 'App secret'}><PasswordInput value={f.app_secret} onChange={(e) => setF({ ...f, app_secret: e.target.value })} required={!data.has_app_secret} autoComplete="off" /></Field>
        <Field label="Template name (optional)"><input value={f.template} onChange={(e) => setF({ ...f, template: e.target.value.toLowerCase() })} placeholder="diil_update" /></Field>
        <Field label="Template language"><input value={f.template_lang} onChange={(e) => setF({ ...f, template_lang: e.target.value })} placeholder="en" /></Field>
      </div>
      <p className="small muted">The token and secret are stored on the shop server only and are never shown again.</p>
      <div className="row"><button className="btn" disabled={busy}>Save</button><button type="button" className="btn ghost" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>}
  </div>);
}

/** Owner: the photo slides on the public landing page (diilautos.com). */
export function LandingSlides() {
  const { data, error, reload } = useData(() => get('/slides'), []);
  const [list, setList] = useState(null); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false); const [caption, setCaption] = useState('');
  const items = list ?? data ?? [];
  const add = async (e) => {
    const files = [...(e.target.files || [])]; e.target.value = ''; if (!files.length) return;
    setErr(null); setBusy(true);
    try { for (const f of files) { const fd = new FormData(); fd.append('caption', caption); fd.append('file', f, f.name); setList(await postForm('/slides', fd)); } setCaption(''); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const save = async (next) => { setErr(null); setList(next); try { setList(await sendNow('PUT', '/slides', { order: next.map((s) => s.id), captions: Object.fromEntries(next.map((s) => [s.id, s.caption])) })); } catch (x) { setErr(x); reload(); setList(null); } };
  const move = (i, d) => { const n = [...items]; const [s] = n.splice(i, 1); n.splice(i + d, 0, s); save(n); };
  const remove = async (s) => { if (!window.confirm('Remove this photo from the website?')) return; try { setList(await sendNow('DELETE', `/slides/${s.id}`)); } catch (x) { setErr(x); } };
  return (<div className="card"><h2 style={{ marginTop: 0 }}>🖼 Landing page photos</h2>
    <p className="small muted">These photos slide on the front page of diilautos.com, in this order. Up to 12. Wide photos (landscape) look best.</p>
    <Err e={error || err} />
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <Field label="Caption for the next photo (optional)"><input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={140} placeholder="e.g. Key programming while you wait" /></Field>
      <label className="btn" style={{ cursor: 'pointer' }}>{busy ? 'Uploading…' : '+ Add photos'}<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden onChange={add} disabled={busy || items.length >= 12} /></label>
    </div>
    {!items.length && <p className="muted small">No photos yet. The front page shows no slides until you add some.</p>}
    <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
      {items.map((s, i) => <div key={s.id} className="row" style={{ alignItems: 'center', gap: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
        <img src={s.src} alt="" style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8, flex: 'none' }} />
        <input value={s.caption} placeholder="Caption (optional)" maxLength={140} style={{ flex: 1, minWidth: 140 }}
          onChange={(e) => setList(items.map((x) => (x.id === s.id ? { ...x, caption: e.target.value } : x)))} onBlur={() => save(items)} />
        <button className="btn sm ghost" disabled={!i} onClick={() => move(i, -1)} title="Move up">↑</button>
        <button className="btn sm ghost" disabled={i === items.length - 1} onClick={() => move(i, 1)} title="Move down">↓</button>
        <button className="btn sm ghost" onClick={() => remove(s)}>Remove</button>
      </div>)}
    </div>
  </div>);
}
