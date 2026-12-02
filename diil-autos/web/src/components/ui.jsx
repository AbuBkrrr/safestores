import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { STATUS, openFile, post } from '../api.js';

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

const openCamera = () => navigator.mediaDevices?.getUserMedia
  ? navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
  : Promise.reject(new Error('no camera'));

/** Live camera: take one or more photos (phones, tablets and laptops). Falls back to picking files. */
export function CameraButton({ onPhoto, label = '📷 Take photo', multiple = true, className = 'btn' }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" className={className} onClick={() => setOpen(true)}>{label}</button>
    {open && <CameraModal onPhoto={onPhoto} multiple={multiple} onClose={() => setOpen(false)} />}
  </>);
}
function CameraModal({ onPhoto, multiple, onClose }) {
  const video = useRef(null); const [err, setErr] = useState(null); const [n, setN] = useState(0); const [flash, setFlash] = useState(false);
  useEffect(() => {
    let stream; let off = false;
    openCamera().then((s) => { if (off) { s.getTracks().forEach((t) => t.stop()); return; } stream = s; video.current.srcObject = s; video.current.play().catch(() => {}); })
      .catch(() => setErr('The camera could not be opened. Allow camera access for this site, or pick photos instead.'));
    return () => { off = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  const snap = () => {
    const v = video.current; if (!v?.videoWidth) return;
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    c.toBlob((b) => {
      if (!b) return;
      onPhoto(new File([b], `photo-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`, { type: 'image/jpeg' }));
      setN((x) => x + 1); setFlash(true); setTimeout(() => setFlash(false), 150);
      if (!multiple) onClose();
    }, 'image/jpeg', 0.85);
  };
  return (<div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}>
    <div className="modal-box">
      {err ? <><div className="warn">{err}</div>
        <input type="file" accept="image/*" capture="environment" multiple={multiple} onChange={(e) => { [...e.target.files].forEach(onPhoto); onClose(); }} /></>
        : <div className="cam"><video ref={video} playsInline muted />{flash && <div className="cam-flash" />}</div>}
      <div className="row between" style={{ marginTop: 10 }}>
        <span className="muted small">{n ? `${n} photo${n > 1 ? 's' : ''} taken` : ''}</span>
        <div className="row">{!err && <button type="button" className="btn" onClick={snap}>📸 Take photo</button>}
          <button type="button" className="btn ghost" onClick={onClose}>{n ? 'Done' : 'Close'}</button></div>
      </div>
    </div>
  </div>);
}

/** Point the camera at a QR code (or barcode). Uses the browser's detector where there is one, else jsQR. */
export function QrScanner({ onCode }) {
  const video = useRef(null); const [err, setErr] = useState(null);
  const done = useRef(false);
  useEffect(() => {
    let stream; let stop = false; let timer;
    const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const det = 'BarcodeDetector' in window ? new window.BarcodeDetector({ formats: ['qr_code', 'code_128', 'ean_13', 'code_39'] }) : null;
    const found = (code) => { if (done.current || !code) return; done.current = true; navigator.vibrate?.(80); onCode(code); };
    const tick = async () => {
      if (stop) return;
      const v = video.current;
      if (v?.videoWidth) {
        try {
          if (det) { const r = await det.detect(v); if (r[0]) return found(r[0].rawValue); }
          const scale = Math.min(1, 720 / v.videoWidth);
          canvas.width = Math.round(v.videoWidth * scale); canvas.height = Math.round(v.videoHeight * scale);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
          if (r?.data) return found(r.data);
        } catch { /* keep looking */ }
      }
      timer = setTimeout(tick, 200);
    };
    openCamera().then((s) => { if (stop) { s.getTracks().forEach((t) => t.stop()); return; } stream = s; video.current.srcObject = s; video.current.play().catch(() => {}); tick(); })
      .catch(() => setErr('The camera could not be opened. Allow camera access for this site, or type the code below.'));
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="warn">{err}</div>;
  return <div className="cam scan"><video ref={video} playsInline muted /><div className="scan-frame" /></div>;
}

/** Confirm an email address with a 6-digit code sent to it. */
export function EmailConfirm({ email, onEmail, verified, onVerified, label = 'Email' }) {
  const [sent, setSent] = useState(null); const [code, setCode] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState(null);
  const send = async () => {
    setErr(null); setBusy(true);
    try { const r = await post('/verify/send', { email }); setSent(r); setCode(''); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  const check = async () => {
    setErr(null); setBusy(true);
    try { const r = await post('/verify/check', { id: sent.id, code }); setSent(null); onVerified(r.email_token, r.email); } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (<div className="f"><label>{label} {verified ? <span className="pill ok-pill">✔ confirmed</span> : email ? <span className="pill">not confirmed</span> : null}</label>
    <div className="row">
      <input type="email" value={email || ''} onChange={(e) => { onEmail(e.target.value); setSent(null); }} placeholder="name@example.com" style={{ flex: 1, minWidth: 180 }} />
      {!verified && email && !sent && <button type="button" className="btn sm" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send code'}</button>}
    </div>
    {sent && <div className="row" style={{ marginTop: 6 }}>
      <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" placeholder="6-digit code from the email" style={{ width: 200 }} autoFocus />
      <button type="button" className="btn sm" disabled={busy || code.length !== 6} onClick={check}>Confirm</button>
      <button type="button" className="btn sm ghost" disabled={busy} onClick={send}>Send again</button>
    </div>}
    {sent && <div className="small muted" style={{ marginTop: 4 }}>Code sent to {sent.email}. Check the inbox (and spam).</div>}
    <Err e={err} />
  </div>);
}

/** Password box with a show / hide button, to check it was typed right. */
export function PasswordInput(props) {
  const [show, setShow] = useState(false);
  return (<div style={{ position: 'relative' }}>
    <input {...props} type={show ? 'text' : 'password'} style={{ ...(props.style || {}), paddingRight: 64 }} />
    <button type="button" onClick={() => setShow(!show)} aria-label={show ? 'Hide password' : 'Show password'}
      style={{ position: 'absolute', right: 6, top: '50%', transform: 'translateY(-50%)', border: 0, background: 'none', color: 'var(--blue)', fontWeight: 600, cursor: 'pointer', padding: '6px 8px' }}>
      {show ? '🙈 Hide' : '👁 Show'}</button>
  </div>);
}
