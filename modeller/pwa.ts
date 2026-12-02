// Installable, offline-capable Modeller. Active only on the PWA build (its page links a web app manifest); the
// claude.ai artifact has no manifest and never registers a service worker.
export function startPwa() {
  if (!document.querySelector('link[rel="manifest"]')) return;
  const bar = document.querySelector('.mxs-top .mxs-right');
  const css = document.createElement('style');
  css.textContent = `.mm-pill{display:inline-flex;align-items:center;gap:6px;font:500 11px system-ui,sans-serif;padding:4px 9px;border-radius:999px;border:1px solid var(--mxs-line,#d3d8e0);color:var(--mxs-muted,#6b7280);white-space:nowrap}
.mm-pill i{width:7px;height:7px;border-radius:50%;background:#9aa3af}.mm-pill.ok i{background:#2e9e5b}.mm-pill.off i{background:#e0a21b}
.mm-toast{position:fixed;left:50%;bottom:max(16px,env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:50;display:flex;gap:10px;align-items:center;background:var(--mxs-panel,#fff);color:var(--mxs-fg,#1d2026);border:1px solid var(--mxs-line,#d3d8e0);border-radius:10px;padding:8px 10px 8px 14px;box-shadow:0 6px 24px rgba(0,0,0,.18);font:13px system-ui,sans-serif}`;
  document.head.append(css);
  const pill = document.createElement('span'); pill.className = 'mm-pill'; pill.hidden = true;
  const dot = document.createElement('i'), txt = document.createElement('span'); pill.append(dot, txt);
  const install = document.createElement('button'); install.className = 'mxs-btn mxs-sm'; install.textContent = 'Install app'; install.hidden = true;
  bar?.prepend(pill, install);
  let ready = false;
  const show = () => {
    pill.hidden = false;
    if (!navigator.onLine) { pill.className = 'mm-pill off'; txt.textContent = ready ? 'Offline · working from this device' : 'Offline'; }
    else if (ready) { pill.className = 'mm-pill ok'; txt.textContent = 'Offline ready'; }
    else { pill.className = 'mm-pill'; txt.textContent = 'Preparing offline…'; }
  };
  addEventListener('online', show); addEventListener('offline', show);

  let deferred: (Event & { prompt(): Promise<unknown> }) | null = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as typeof deferred; install.hidden = false; });
  install.onclick = async () => { await deferred?.prompt(); deferred = null; install.hidden = true; };
  addEventListener('appinstalled', () => { install.hidden = true; });

  if (!('serviceWorker' in navigator)) return;
  const toast = (reg: ServiceWorkerRegistration) => {
    if (document.querySelector('.mm-toast')) return;
    const t = document.createElement('div'); t.className = 'mm-toast'; t.setAttribute('role', 'status');
    const b = document.createElement('button'); b.className = 'mxs-btn mxs-sm mxs-accent'; b.textContent = 'Reload';
    const x = document.createElement('button'); x.className = 'mxs-btn mxs-sm'; x.textContent = 'Later';
    t.append('A new version of Modeller is ready.', b, x); document.body.append(t);
    b.onclick = () => reg.waiting?.postMessage('SKIP_WAITING');
    x.onclick = () => t.remove();
  };
  show();
  void navigator.serviceWorker.register('./sw.js').then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) toast(reg);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) toast(reg); });
    });
  }).catch(() => { pill.hidden = true; });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!navigator.serviceWorker.controller || reloading) return; if (ready) { reloading = true; location.reload(); } });
  void navigator.serviceWorker.ready.then(() => { ready = true; show(); void navigator.storage?.persist?.(); });
}
