import { useState } from 'react';
import { labelSettings, saveLabelSettings, labelSupport, findAppPrinters, printLabels, testLabel, printerLanguage } from '../utils/labelPrinter.js';

const HOW = {
  app: 'Bluetooth, from this app (Android)',
  serial: 'Bluetooth COM port (Windows app / Chrome on a computer)',
  ble: 'Bluetooth LE, from Chrome (e.g. Y50_…_BLE)',
  system: 'Print dialog / printer driver (e.g. FlashLabel Windows driver)',
};

/** Choose and test the Bluetooth label printer (FlashLabel / TSPL). Settings stay on this device. */
export default function LabelPrinterSetup({ open: startOpen = false }) {
  const [open, setOpen] = useState(startOpen);
  const [s, setS] = useState(labelSettings);
  const [list, setList] = useState(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const can = labelSupport();
  const set = (patch) => setS(saveLabelSettings(patch));
  const run = async (fn) => { setErr(''); setMsg(''); setBusy(true); try { setMsg(await fn() || ''); } catch (e) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const find = (search) => run(async () => { const d = await findAppPrinters({ search }); setList(d); return d.length ? '' : search ? 'No printer found. Turn the printer on, keep it close, and try again.' : 'No paired printer yet: press “Search nearby”.'; });
  const num = (k, min, max) => (e) => set({ [k]: Math.min(max, Math.max(min, Number(e.target.value) || min)) });
  const box = { border: '1px solid #cbd5e1', borderRadius: 10, padding: 12, margin: '10px 0', background: '#fff', color: '#0f172a' };
  const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '6px 0' };
  if (!open) return <button type="button" className="btn" onClick={() => setOpen(true)}>🏷 Label printer: {s.name || HOW[s.how]?.split(' (')[0]}</button>;
  return (
    <div style={box}>
      <b>🏷 Label printer</b>
      <p style={{ fontSize: 13, margin: '4px 0', color: '#475569' }}>Prints straight to FlashLabel and other Bluetooth label printers (Y50, Y810BT, Y812BT, A318BT…), no FlashLabel app needed. Close the FlashLabel app first: a printer talks to one app at a time.</p>
      {err && <div style={{ color: '#b91c1c', fontSize: 14 }}>{err}</div>}
      {msg && <div style={{ color: '#15803d', fontSize: 14 }}>{msg}</div>}
      <div style={row}><label>Connect by&nbsp;
        <select value={s.how} onChange={(e) => set({ how: e.target.value })}>
          {Object.entries(HOW).filter(([k]) => can[k] || k === s.how).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select></label></div>
      {s.how === 'app' && <div>
        <div style={row}>Printer: <b>{s.name || 'not chosen'}</b>
          <button type="button" className="btn" disabled={busy} onClick={() => find(false)}>Paired printers</button>
          <button type="button" className="btn" disabled={busy} onClick={() => find(true)}>{busy ? 'Searching…' : 'Search nearby'}</button></div>
        {list && list.map((d) => <button type="button" key={d.address} className="btn" style={{ display: 'block', margin: '4px 0', textAlign: 'left', fontWeight: d.address === s.address ? 700 : 400 }}
          onClick={() => { set({ address: d.address, name: d.name || d.address }); setList(null); setMsg(`Chosen: ${d.name || d.address}`); }}>{d.address === s.address ? '✔ ' : ''}{d.name || '(no name)'} <small>{d.address}{d.likely ? ' · label printer' : ''}</small></button>)}
      </div>}
      {s.how === 'serial' && <p style={{ fontSize: 13, color: '#475569' }}>Windows: Settings → Bluetooth → Add device → pick the printer (PIN 0000 or 1234 if asked). Then press “Print test label” and choose the printer’s Bluetooth COM port.</p>}
      {s.how === 'system' && <p style={{ fontSize: 13, color: '#475569' }}>Install the printer’s Windows driver (FlashLabel: help.flashlabel.com → “Install driver on Windows via Bluetooth”), then pick it in the print dialog and set the paper to the label size.</p>}
      <div style={row}>
        <label>Label width <input type="number" min="15" max="110" value={s.w} onChange={num('w', 15, 110)} style={{ width: 70 }} /> mm</label>
        <label>height <input type="number" min="10" max="200" value={s.h} onChange={num('h', 10, 200)} style={{ width: 70 }} /> mm</label>
      </div>
      {s.how !== 'system' && <div style={row}>
        <label>Printer type <select value={s.lang} onChange={(e) => set({ lang: e.target.value })}>
          <option value="auto">Automatic{s.name ? ` (${printerLanguage({ ...s, lang: 'auto' }) === 'ypl' ? 'Y50 type' : 'TSPL'})` : ''}</option>
          <option value="tspl">TSPL (Y810BT, Y812BT, A318BT, most label printers)</option>
          <option value="ypl">Y50 type (Y50, Y50P, U8)</option>
        </select></label>
      </div>}
      {s.how !== 'system' && <div style={row}>
        <label>Paper <select value={s.gap} onChange={(e) => set({ gap: e.target.value })}><option value="gap">Labels with gaps</option><option value="mark">Black mark</option><option value="none">Continuous roll</option></select></label>
        <label>Darkness <input type="range" min="1" max="15" value={s.density} onChange={num('density', 1, 15)} /> {s.density}</label>
      </div>}
      <div style={row}>
        <button type="button" className="btn" disabled={busy} onClick={() => run(() => printLabels([testLabel(s)], { ask: s.how !== 'app' }))}>🖨️ Print test label</button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>Done</button>
      </div>
    </div>
  );
}
