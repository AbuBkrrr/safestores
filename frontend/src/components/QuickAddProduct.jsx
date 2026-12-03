import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api from '../api/client.js';
import { Alert } from './ui.jsx';
import { lookOfFile, packLook, rankProducts } from '../utils/visualMatch.js';
import { polishFile } from '../utils/photoPolish.js';
import ProductCamera from './ProductCamera.jsx';

/**
 * The fast way to add a product: photo, name, what it cost, what it sells
 * for, how many — and it is on the shelf and sellable at once. Everything
 * else (SKU, unit, reorder level…) gets a sensible default and can be edited
 * later. "Save & next" keeps the category so a whole delivery goes in quickly.
 */
export default function QuickAddProduct({ storeId, categories = [], defaultUnit = 'piece', autoShelf = false, products, onAdded, onClose }) {
  const { t } = useTranslation();
  const empty = { name: '', cost: '', price: '', qty: '', expiry: '', category: '', barcode: '', onShelf: true };
  const [f, setF] = useState(empty);
  const [photo, setPhoto] = useState(null);
  const [preview, setPreview] = useState('');
  const [like, setLike] = useState(null); // an existing product the photo looks like
  const known = useRef(null);

  // A photo of the item: shown, and checked against products the app already
  // knows by sight, so the same item isn't added twice.
  const [looks, setLooks] = useState([]); // views of the item from the live camera (for recognition at checkout)
  const [cam, setCam] = useState(false);
  const choosePhoto = async (raw, camLooks) => {
    // Gallery / device-camera photos are tidied the same way as live-camera ones; recognition uses the original.
    const file = raw && !camLooks ? await polishFile(raw) : raw;
    setLooks(camLooks || []);
    if (raw && !camLooks) lookOfFile(raw).then((l) => l && setLooks([l])).catch(() => {});
    setPhoto(file || null); setLike(null);
    setPreview((old) => { if (old) URL.revokeObjectURL(old); return file ? URL.createObjectURL(file) : ''; });
    if (!file) return;
    try {
      if (!known.current) {
        const [looks, list] = await Promise.all([
          api.get(`/stores/${storeId}/product-looks`).then((r) => (Array.isArray(r.data) ? r.data : [])),
          products ? Promise.resolve(products) : api.get(`/stores/${storeId}/products`).then((r) => r.data),
        ]);
        known.current = { looks, byId: new Map(list.map((p) => [p.id, p])) };
      }
      const look = camLooks?.[0] || await lookOfFile(raw);
      const ranked = look ? rankProducts(look, known.current.looks.filter((l) => known.current.byId.has(l.product_id))) : [];
      if (ranked[0] && ranked[0].score >= 0.85) setLike(known.current.byId.get(ranked[0].productId));
    } catch { /* recognition is a help, never a blocker */ }
  };
  const [more, setMore] = useState(false); // buying price, category, barcode/QR: only if wanted
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const nameRef = useRef();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const markup = Number(f.cost) > 0 && Number(f.price) > 0 ? Math.round(((Number(f.price) / Number(f.cost)) - 1) * 1000) / 10 : null;

  const save = async (e, next) => {
    e?.preventDefault();
    setError(''); setDone('');
    const cost = Number(f.cost); const price = Number(f.price); const qty = Math.max(0, Number(f.qty) || 0);
    if (!f.name.trim()) return setError(t('quickAdd.needName'));
    if (!(price > 0)) return setError(t('quickAdd.needPrice'));
    // No buying price known: use the selling price (profit shows as 0 until a real cost is entered).
    const costPrice = cost > 0 ? cost : price;
    setBusy(true);
    try {
      const sku = (f.barcode || `${f.name.trim().replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'ITEM'}-${Date.now().toString(36).slice(-5).toUpperCase()}`);
      const { data: p } = await api.post(`/stores/${storeId}/products`, {
        name: f.name.trim(), sku, category: f.category.trim() || null, unit: defaultUnit, soldBy: 'unit',
        costPrice, priceMultiplier: price / costPrice, initialBackroomQty: qty, putOnShelf: autoShelf || f.onShelf ? qty : 0,
        barcode: f.barcode || undefined, expiryDate: f.expiry || undefined,
      });
      if (photo) {
        const fd = new FormData(); fd.append('photo', photo);
        await api.post(`/stores/${storeId}/products/${p.id}/photo`, fd).catch(() => {});
        // Every view of the item is learnt, so the till camera knows it from more angles.
        const views = looks.length ? looks : [await lookOfFile(photo)].filter(Boolean);
        for (const look of views) api.post(`/stores/${storeId}/products/${p.id}/looks`, { sig: packLook(look) }).catch(() => {});
      }
      setDone(t('quickAdd.added', { name: p.name }));
      onAdded?.(p);
      setF({ ...empty, category: f.category });
      choosePhoto(null);
      if (next) setTimeout(() => nameRef.current?.focus(), 50); else onClose?.();
    } catch (err) {
      setError(err.response?.data?.error || t('common.errorGeneric'));
    } finally { setBusy(false); }
  };

  return (
    <form className="card" onSubmit={(e) => save(e, true)}>
      <h3>⚡ {t('quickAdd.title')}</h3>
      <p className="help-text">{t('quickAdd.helpShort')}</p>
      <Alert type="error">{error}</Alert>
      <Alert type="success">{done}</Alert>
      <div className="form-group">
        <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn secondary" style={{ display: 'inline-flex', gap: 6 }} onClick={() => setCam(true)}>📷 {photo ? t('quickAdd.photoRetake') : t('quickAdd.photoTake')}</button>
          <label htmlFor="qa-gallery" className="btn secondary" style={{ display: 'inline-flex', gap: 6, cursor: 'pointer' }}>🖼️ {t('quickAdd.photoGallery')}</label>
        </div>
        <input id="qa-photo" type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={(e) => choosePhoto(e.target.files?.[0])} />
        <input id="qa-gallery" type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => choosePhoto(e.target.files?.[0])} />
        {cam && <ProductCamera onShot={(file, l) => choosePhoto(file, l)} onClose={() => setCam(false)} onFallback={() => document.getElementById('qa-photo')?.click()} />}
        {preview && <img src={preview} alt="" style={{ display: 'block', marginTop: 8, maxWidth: 160, maxHeight: 160, borderRadius: 8, objectFit: 'cover' }} />}
        <span className="help-text">{t('quickAdd.photoHelp')}</span>
      </div>
      {like && <Alert type="info">{t('quickAdd.looksLike', { name: like.name })}</Alert>}
      <div className="grid grid-2">
        <div className="form-group"><label htmlFor="qa-name">{t('quickAdd.name')}</label><input id="qa-name" ref={nameRef} value={f.name} onChange={set('name')} autoFocus autoComplete="off" /></div>
        <div className="form-group">
          <label htmlFor="qa-price">{t('quickAdd.price')}</label>
          <input id="qa-price" type="number" inputMode="decimal" min="0" step="0.01" value={f.price} onChange={set('price')} />
          {markup !== null && <span className="help-text">{t('quickAdd.profit', { pct: markup })}</span>}
        </div>
        <div className="form-group"><label htmlFor="qa-qty">{t('quickAdd.qty')}</label><input id="qa-qty" type="number" inputMode="numeric" min="0" step="1" value={f.qty} onChange={set('qty')} /></div>
        <div className="form-group"><label htmlFor="qa-exp">{t('quickAdd.expiry')}</label><input id="qa-exp" type="date" value={f.expiry} onChange={set('expiry')} /><span className="help-text">{t('quickAdd.expiryHelp')}</span></div>
      </div>
      {!more && <button type="button" className="link-btn" onClick={() => setMore(true)}>➕ {t('quickAdd.more')}</button>}
      {more && (
        <div className="grid grid-2">
          <div className="form-group"><label htmlFor="qa-cost">{t('quickAdd.cost')}</label><input id="qa-cost" type="number" inputMode="decimal" min="0" step="0.01" value={f.cost} onChange={set('cost')} /></div>
          <div className="form-group">
            <label htmlFor="qa-cat">{t('quickAdd.category')}</label>
            <input id="qa-cat" list="qa-cats" value={f.category} onChange={set('category')} autoComplete="off" />
            <datalist id="qa-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
          <div className="form-group"><label htmlFor="qa-bar">{t('quickAdd.barcode')}</label><input id="qa-bar" value={f.barcode} onChange={set('barcode')} autoComplete="off" /></div>
          {!autoShelf && <label className="flex" style={{ alignItems: 'center', gap: 8 }}><input type="checkbox" checked={f.onShelf} onChange={set('onShelf')} /> {t('quickAdd.onShelf')}</label>}
        </div>
      )}
      <div className="flex mt-1" style={{ gap: 8 }}>
        <button className="btn" disabled={busy}>{busy ? t('quickAdd.saving') : t('quickAdd.saveNext')}</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={(e) => save(e, false)}>{t('quickAdd.saveClose')}</button>
        {onClose && <button type="button" className="btn secondary" onClick={onClose}>{t('common.cancel')}</button>}
      </div>
    </form>
  );
}
