import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import FullCamera from './FullCamera.jsx';
import { lookOf } from '../utils/visualMatch.js';
import { polishSource } from '../utils/photoPolish.js';

/**
 * Live camera for a product photo (phones, tablets, laptops). One tap takes the
 * photo (polished) and three quick views of the item, so the till camera can
 * recognise it at checkout from slightly different angles and light.
 * If the camera can't be opened, onFallback() lets the device's own camera / file picker take over.
 */
export default function ProductCamera({ onShot, onClose, onFallback }) {
  const { t } = useTranslation();
  const video = useRef(null); const [busy, setBusy] = useState(false); const [flash, setFlash] = useState(false);
  useEffect(() => {
    let stream; let off = false;
    const open = navigator.mediaDevices?.getUserMedia
      ? navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      : Promise.reject(new Error('no camera'));
    open.then((s) => { if (off) { s.getTracks().forEach((x) => x.stop()); return; } stream = s; if (video.current) { video.current.srcObject = s; video.current.play().catch(() => {}); } })
      .catch(() => { onClose(); onFallback?.(); });
    return () => { off = true; stream?.getTracks().forEach((x) => x.stop()); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const snap = async () => {
    const v = video.current; if (!v?.videoWidth || busy) return;
    setBusy(true); setFlash(true); setTimeout(() => setFlash(false), 120);
    const frame = () => { const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0); return c; };
    const first = frame();
    const looks = [];
    try { looks.push(lookOf(first)); } catch { /* ignore */ }
    for (const wait of [250, 250]) { await new Promise((r) => setTimeout(r, wait)); try { looks.push(lookOf(frame())); } catch { /* ignore */ } }
    const file = await polishSource(first);
    setBusy(false);
    if (file) { onShot(file, looks.filter(Boolean)); onClose(); }
  };

  return (<FullCamera onClose={onClose} hint={t('quickAdd.cameraHint', 'Put the product in the box, then tap the button. Plain background, good light.')}
    footer={<div style={{ display: 'flex', justifyContent: 'center' }}>
      <button type="button" onClick={snap} disabled={busy} aria-label={t('quickAdd.shutter', 'Take photo')}
        style={{ width: 74, height: 74, borderRadius: '50%', border: '5px solid #fff', background: busy ? '#94a3b8' : 'rgba(255,255,255,.35)', cursor: 'pointer' }} />
    </div>}>
    <video ref={video} playsInline muted />
    <div style={{ position: 'absolute', zIndex: 1, left: '50%', top: '50%', width: 'min(78vw, 70vh)', aspectRatio: '1', transform: 'translate(-50%, -50%)', border: '3px solid rgba(255,255,255,.9)', borderRadius: 18, boxShadow: '0 0 0 9999px rgba(0,0,0,.35)', pointerEvents: 'none' }} />
    {flash && <div style={{ position: 'absolute', inset: 0, zIndex: 2, background: '#fff', opacity: 0.7 }} />}
  </FullCamera>);
}
