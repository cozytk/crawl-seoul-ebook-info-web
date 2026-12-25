// An installed app can resume an old document without a navigation. Never
// reload over a draft, an open dialog or a running sync without a user action.
const entry = document.querySelector('script[type="module"][src]');
let lastCheck = Date.now();
async function checkRelease() {
  if (!entry || document.hidden || !navigator.onLine || Date.now()-lastCheck < 900000) return;
  lastCheck = Date.now();
  try {
    const response = await fetch(location.pathname,{cache:'no-store',signal:AbortSignal.timeout(6000)});
    if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
    const latest = new DOMParser().parseFromString(await response.text(),'text/html')
      .querySelector('script[type="module"][src]')?.getAttribute('src');
    if (!latest || latest === entry.getAttribute('src') || document.querySelector('.release-update')) return;
    const button = document.createElement('button');
    button.className = 'release-update text-button';
    button.type = 'button';
    button.textContent = '새 버전으로 다시 열기';
    button.onclick = () => location.reload();
    document.querySelector('.site-header')?.after(button);
  } catch { /* No update prompt when offline. */ }
}
window.addEventListener('pageshow',checkRelease);
window.addEventListener('online',checkRelease);
document.addEventListener('visibilitychange',checkRelease);
