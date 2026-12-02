// "Install DiiL Autos" prompt on the staff sign-in page, once per visit (not inside the installed apps):
// Android: download the app (APK) · Windows: download the installer · iPhone/iPad: Add to Home Screen.
(function () {
  try { if (sessionStorage.getItem('diil_install_shown')) return; } catch (e) { /* private mode */ }
  var ua = navigator.userAgent;
  var installed = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone || window.Capacitor || /Electron|DiiLAutosApp/i.test(ua);
  if (installed) return;
  var ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var android = /Android/i.test(ua);
  var windows = /Windows NT/i.test(ua);
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); deferred = e; if (!android && !windows && !ios && !shown) show(); });

  var shown = false;
  function el(html) { var d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; }
  function show() {
    if (shown || location.pathname !== '/login') return; // staff sign-in page only
    var body, actions;
    if (android) {
      body = '<b>Get the DiiL Autos app</b><span>Install it on this phone: quicker to open, with camera scanning and job alerts.</span><small>When the download finishes, open it and allow installing from your browser if asked.</small>';
      actions = '<a class="dl-go" href="/download/android">⬇ Download Android app</a>';
    } else if (ios) {
      var safari = !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
      body = '<b>Add DiiL Autos to your Home Screen</b>' + (safari
        ? '<span>Tap <svg viewBox="0 0 24 24" width="18" height="18" style="vertical-align:-3px" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v13M7 8l5-5 5 5"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg> <b>Share</b> at the bottom of Safari, then <b>Add to Home Screen</b>.</span>'
        : '<span>Open this page in <b>Safari</b>, tap <b>Share</b>, then <b>Add to Home Screen</b>.</span>');
      actions = '<button class="dl-go" data-close>Got it</button>';
    } else if (windows) {
      body = '<b>Get DiiL Autos for Windows</b><span>Install it on this computer: its own window and a desktop shortcut.</span><small>If Windows shows a warning, click <b>More info → Run anyway</b>.</small>';
      actions = '<a class="dl-go" href="/download/windows">⬇ Download for Windows</a>';
    } else if (deferred) {
      body = '<b>Install DiiL Autos</b><span>Add it to this computer for quick access.</span>';
      actions = '<button class="dl-go" data-install>Install</button>';
    } else return;
    shown = true;
    try { sessionStorage.setItem('diil_install_shown', '1'); } catch (e) { /* ignore */ }
    var css = '#dl-install{position:fixed;left:12px;right:12px;bottom:12px;z-index:9999;max-width:460px;margin:0 auto;background:#0b1d45;color:#fff;border-radius:18px;padding:16px 16px 14px 76px;box-shadow:0 20px 50px rgba(0,0,0,.35);font:14px/1.45 Inter,system-ui,sans-serif;animation:dlUp .35s ease}'
      + '#dl-install img{position:absolute;left:16px;top:16px;width:46px;height:46px;border-radius:12px}'
      + '#dl-install b{display:block;font-size:16px;margin-bottom:2px}#dl-install span{display:block;opacity:.9}#dl-install small{display:block;opacity:.7;margin-top:6px;font-size:12px}'
      + '#dl-install .dl-row{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}'
      + '#dl-install .dl-go{background:#1d63ff;color:#fff;border:0;border-radius:10px;padding:10px 14px;font:700 14px Inter,system-ui,sans-serif;text-decoration:none;cursor:pointer}'
      + '#dl-install .dl-no{background:transparent;color:#cbd5e1;border:1px solid rgba(255,255,255,.25);border-radius:10px;padding:10px 14px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer}'
      + '#dl-install .dl-x{position:absolute;top:8px;right:10px;background:none;border:0;color:#94a3b8;font-size:20px;cursor:pointer}'
      + '@keyframes dlUp{from{transform:translateY(30px);opacity:0}}@media print{#dl-install{display:none}}';
    document.head.appendChild(el('<style>' + css + '</style>'));
    var box = el('<div id="dl-install" role="dialog" aria-label="Install DiiL Autos"><img src="/icon-192.png" alt=""><button class="dl-x" data-close aria-label="Close">×</button>'
      + body + '<div class="dl-row">' + actions + '<button class="dl-no" data-close>Not now</button></div></div>');
    document.body.appendChild(box);
    box.addEventListener('click', function (e) {
      var t = e.target.closest('[data-close],[data-install],a.dl-go');
      if (!t) return;
      if (t.hasAttribute('data-install') && deferred) { deferred.prompt(); deferred = null; }
      setTimeout(function () { box.remove(); }, t.tagName === 'A' ? 400 : 0);
    });
  }
  // The sign-in page can be reached without a page load (redirect inside the app), so keep checking for a few seconds.
  var tries = 0, t = setInterval(function () { if (shown || ++tries > 20) return clearInterval(t); if (location.pathname === '/login' && (android || ios || windows || deferred)) show(); }, 1000);
})();
