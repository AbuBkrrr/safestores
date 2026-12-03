import { useState } from 'react';
import { get, post, me, token, setSession } from '../api.js';
import { Err, Field, QR, useData, PasswordInput } from '../components/ui.jsx';

/** Two-step sign-in for the signed-in person: turn on with an authenticator app, backup codes, turn off. */
export default function Security({ gate }) {
  const { data, error, reload } = useData(() => get('/me/2fa'), []);
  const [setup, setSetup] = useState(null); const [code, setCode] = useState(''); const [codes, setCodes] = useState(null);
  const [off, setOff] = useState({ password: '', code: '' }); const [err, setErr] = useState(null); const [busy, setBusy] = useState(false);
  const run = async (fn) => { setErr(null); setBusy(true); try { await fn(); } catch (x) { setErr(x); } finally { setBusy(false); } };
  const start = () => run(async () => { setSetup(await post('/me/2fa/setup', {})); setCode(''); });
  const enable = (e) => { e.preventDefault(); run(async () => { const r = await post('/me/2fa/enable', { code }); setCodes(r.backup_codes); setSetup(null); setSession(token(), { ...me(), twofa_enabled: true }); reload(); }); };
  const disable = (e) => { e.preventDefault(); run(async () => { await post('/me/2fa/disable', off); setSession(token(), { ...me(), twofa_enabled: false }); setOff({ password: '', code: '' }); reload(); }); };
  const newCodes = () => { const c = prompt('Enter the current 6-digit code from your app'); if (c) run(async () => setCodes((await post('/me/2fa/backup-codes', { code: c })).backup_codes)); };

  const inApp = typeof window !== 'undefined' && window.Capacitor; // the DiiL Android app
  return (<div className="card" style={{ maxWidth: 620, margin: gate ? '30px auto' : undefined }}>
    {inApp && !gate && <p className="small"><a href="https://localhost/index.html?choose=1">📡 Change server (online / shop Wi-Fi)</a></p>}
    <h1>🔒 Two-step sign-in</h1>
    {gate && <div className="warn">The owner requires two-step sign-in for every account. Turn it on to continue.</div>}
    <p className="muted">After your password, you also type a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator or Authy). Someone who learns your password still cannot sign in.</p>
    <Err e={err || error} />

    {codes && <div className="ok">
      <b>Save these backup codes now.</b> Each one works once, if you lose your phone. Write them down or keep them somewhere safe; they will not be shown again.
      <pre style={{ fontSize: 16, letterSpacing: 1, columns: 2, margin: '10px 0' }}>{codes.join('\n')}</pre>
      <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(codes.join('\n')); }}>Copy</button>
      {gate && <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => window.location.replace('/home')}>I have saved them: continue</button>}
    </div>}

    {data && !data.enabled && !setup && !codes && <button className="btn" disabled={busy} onClick={start}>Turn on two-step sign-in</button>}

    {setup && <form onSubmit={enable}>
      <p><b>1.</b> Open the authenticator app, tap <b>+</b> and scan this code:</p>
      <div style={{ background: '#fff', display: 'inline-block', padding: 8, borderRadius: 10 }}><QR text={setup.uri} size={190} /></div>
      <p className="small muted">Can't scan? Choose “enter a setup key” and type: <code style={{ userSelect: 'all' }}>{setup.secret.match(/.{1,4}/g).join(' ')}</code></p>
      <p><b>2.</b> Type the 6-digit code the app shows:</p>
      <div className="row"><input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" style={{ width: 160, fontSize: 20, letterSpacing: 4 }} autoFocus />
        <button className="btn" disabled={busy || code.length !== 6}>Turn on</button></div>
    </form>}

    {data?.enabled && !codes && <>
      <p className="ok">✔ Two-step sign-in is on. {data.backup_left} backup code(s) left.</p>
      <button className="btn ghost sm" onClick={newCodes}>Make new backup codes</button>
      {!(data.required && me()?.role !== 'owner') && <form onSubmit={disable} style={{ marginTop: 16, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
        <h3>Turn off</h3>
        <div className="grid"><Field label="Password"><PasswordInput value={off.password} onChange={(e) => setOff({ ...off, password: e.target.value })} required /></Field>
          <Field label="Code from the app (or a backup code)"><input value={off.code} onChange={(e) => setOff({ ...off, code: e.target.value })} required /></Field></div>
        <button className="btn ghost sm" style={{ color: 'var(--red)', borderColor: 'var(--red)' }} disabled={busy}>Turn off two-step sign-in</button>
      </form>}
    </>}
  </div>);
}
