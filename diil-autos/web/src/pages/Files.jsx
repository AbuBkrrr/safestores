// Owner: a private file cabinet (folders of files kept on the DiiL server and
// included in the daily backup) and a link to the owner's Google Drive folder.
import { useState } from 'react';
import { get, postForm, sendNow, download } from '../api.js';
import { Err, Field, useData } from '../components/ui.jsx';

const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const enc = encodeURIComponent;
// A Drive folder link → the folder's id, for the built-in view (works when the folder is shared by link).
const driveFolderId = (url) => (url || '').match(/\/folders\/([\w-]{10,})/)?.[1] || (url || '').match(/[?&]id=([\w-]{10,})/)?.[1] || null;

export default function Files() {
  const { data, error, reload } = useData(() => get('/owner-files'), []);
  const [open, setOpen] = useState('General'); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const [newFolder, setNewFolder] = useState(''); const [drive, setDrive] = useState(null); const [showDrive, setShowDrive] = useState(false);
  const act = async (fn) => { setErr(null); try { await fn(); reload(); } catch (x) { setErr(x); } };
  const folders = data?.folders || [];
  const cur = folders.find((f) => f.name === open) || folders[0];
  const upload = async (e) => {
    const files = [...(e.target.files || [])]; e.target.value = ''; if (!files.length || !cur) return;
    setBusy(true);
    await act(async () => { for (const f of files) { const fd = new FormData(); fd.append('folder', cur.name); fd.append('file', f, f.name); await postForm('/owner-files', fd); } });
    setBusy(false);
  };
  const driveUrl = data?.drive_url || ''; const folderId = driveFolderId(driveUrl);
  return (<>
    <h1>📁 Files</h1>
    <Err e={error || err} />
    <div className="card">
      <h2 style={{ marginTop: 0 }}>Google Drive</h2>
      {driveUrl && drive === null ? <>
        <div className="row"><a className="btn" href={driveUrl} target="_blank" rel="noreferrer">Open Google Drive folder ↗</a>
          {folderId && <button className="btn ghost" onClick={() => setShowDrive(!showDrive)}>{showDrive ? 'Hide' : 'Show'} here</button>}
          <button className="btn ghost sm" onClick={() => setDrive(driveUrl)}>Change link</button></div>
        {showDrive && folderId && <iframe title="Google Drive folder" src={`https://drive.google.com/embeddedfolderview?id=${folderId}#grid`} style={{ width: '100%', height: 480, border: '1px solid var(--line)', borderRadius: 10, marginTop: 10 }} />}
        {showDrive && <p className="small muted">If the folder looks empty here, share it in Google Drive with "Anyone with the link", or use the Open button.</p>}
      </> : <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); act(async () => { await sendNow('PUT', '/settings/drive', { url: drive ?? '' }); setDrive(null); }); }}>
        <Field label="Link to your Google Drive folder"><input value={drive ?? ''} onChange={(e) => setDrive(e.target.value)} placeholder="https://drive.google.com/drive/folders/…" style={{ minWidth: 280 }} /></Field>
        <button className="btn">Save link</button>{driveUrl && <button type="button" className="btn ghost" onClick={() => setDrive(null)}>Cancel</button>}
      </form>}
      <p className="small muted" style={{ marginBottom: 0 }}>In Google Drive, open the folder and copy the link from the address bar.</p>
    </div>

    <div className="card">
      <h2 style={{ marginTop: 0 }}>Files kept on DiiL</h2>
      <p className="small muted">Only you (the owner) can see these. They are copied in the daily backup.</p>
      <div className="row" style={{ flexWrap: 'wrap' }}>
        {folders.map((f) => <button key={f.name} className={`btn sm${cur?.name === f.name ? '' : ' ghost'}`} onClick={() => setOpen(f.name)}>📂 {f.name} <span className="small">({f.files.length})</span></button>)}
        <form className="row" onSubmit={(e) => { e.preventDefault(); const n = newFolder.trim(); if (!n) return; act(async () => { const r = await sendNow('POST', '/owner-files/folders', { name: n }); setNewFolder(''); setOpen(r.name); }); }}>
          <input value={newFolder} onChange={(e) => setNewFolder(e.target.value)} placeholder="New folder name" maxLength={60} style={{ width: 170 }} /><button className="btn sm ghost">+ Folder</button></form>
      </div>
      {cur && <>
        <div className="row" style={{ marginTop: 12, justifyContent: 'space-between' }}>
          <b>📂 {cur.name}</b>
          <div className="row"><label className="btn" style={{ cursor: 'pointer' }}>{busy ? 'Uploading…' : '+ Upload files'}<input type="file" multiple hidden onChange={upload} disabled={busy} /></label>
            {cur.name !== 'General' && !cur.files.length && <button className="btn ghost sm" onClick={() => act(async () => { await sendNow('DELETE', `/owner-files/folders/${enc(cur.name)}`); setOpen('General'); })}>Delete folder</button>}</div>
        </div>
        <div className="scroll"><table><thead><tr><th>Name</th><th>Size</th><th>Added</th><th /></tr></thead><tbody>
          {cur.files.map((f) => <tr key={f.name}><td><b>{f.name}</b></td><td className="small">{size(f.size)}</td><td className="small">{new Date(f.modified).toLocaleDateString()}</td>
            <td style={{ whiteSpace: 'nowrap' }}><button className="btn sm ghost" onClick={() => act(() => download(`/owner-files/${enc(cur.name)}/${enc(f.name)}`, f.name))}>Download</button>
              <button className="btn sm ghost" onClick={() => window.confirm(`Delete ${f.name}?`) && act(() => sendNow('DELETE', `/owner-files/${enc(cur.name)}/${enc(f.name)}`))}>Delete</button></td></tr>)}
          {!cur.files.length && <tr><td colSpan={4} className="muted">No files in this folder yet.</td></tr>}
        </tbody></table></div>
      </>}
    </div>
  </>);
}
