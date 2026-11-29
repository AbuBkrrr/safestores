import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { STATUS, openFile } from '../api.js';

export const Chip = ({ status }) => { const [t, c] = STATUS[status] || [status, '#64748b']; return <span className="chip" style={{ background: c }}>{t}</span>; };
export const Err = ({ e }) => (e ? <div className="err">{String(e.message || e)}</div> : null);
export const Field = ({ label, children }) => <div className="f"><label>{label}</label>{children}</div>;

/** Finger / mouse signature, returned as an image. */
export function SignaturePad({ onChange }) {
  const ref = useRef(null); const drawing = useRef(false);
  useEffect(() => {
    const c = ref.current; const r = c.getBoundingClientRect();
    c.width = r.width * 2; c.height = r.height * 2;
    const ctx = c.getContext('2d'); ctx.scale(2, 2); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#0f172a';
  }, []);
  const pos = (e) => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e) => { drawing.current = true; const ctx = ref.current.getContext('2d'); ctx.beginPath(); ctx.moveTo(...pos(e)); ref.current.setPointerCapture(e.pointerId); };
  const move = (e) => { if (!drawing.current) return; const ctx = ref.current.getContext('2d'); ctx.lineTo(...pos(e)); ctx.stroke(); };
  const up = () => { if (!drawing.current) return; drawing.current = false; onChange(ref.current.toDataURL('image/png')); };
  const clear = () => { const c = ref.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); onChange(null); };
  return (<div><canvas ref={ref} className="sig" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />
    <button type="button" className="btn ghost sm" onClick={clear}>Clear signature</button></div>);
}

export function QR({ text, size = 110 }) {
  const [src, setSrc] = useState('');
  useEffect(() => { QRCode.toDataURL(String(text), { margin: 1, width: size * 2 }).then(setSrc).catch(() => {}); }, [text, size]);
  return src ? <img src={src} alt={text} width={size} height={size} /> : null;
}

/** A stored photo, loaded with the sign-in token. */
export function Photo({ id, alt }) {
  const [src, setSrc] = useState('');
  useEffect(() => { let u; openFile(id, null, true).then((x) => { u = x; setSrc(x); }).catch(() => {}); return () => u && URL.revokeObjectURL(u); }, [id]);
  return src ? <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={alt || ''} /></a> : <span className="muted small">…</span>;
}

/** Load data for a screen; reload() after changes. */
export function useData(fn, deps) {
  const [state, set] = useState({ data: null, error: null, loading: true });
  const run = () => fn().then((data) => set({ data, error: null, loading: false })).catch((error) => set((s) => ({ ...s, error, loading: false })));
  useEffect(() => { run(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: run };
}
