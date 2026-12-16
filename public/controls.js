// A common drawing grid. Labels and state belong to the native control.
const paths = {
  more: 'M5 12h.3m6.6 0h.3m6.6 0h.3',
  add: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18 18 6',
  next: 'M4 12h15m-6-6 6 6-6 6',
  down: 'M12 4v15m-6-6 6 6 6-6',
  fold: 'm6 9 6 6 6-6',
  external: 'M5 19 18 6M7 6h11v11',
  filter: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4v6h4V4zM13 14v6h4v-6z',
  edit: 'M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6',
  offline: 'm3 3 18 18M2 9l3-2m4-2a16 16 0 0 1 13 4M5 13a10 10 0 0 1 5-3m6 1 3 2M9 17q3-3 6 0M12 20h.1',
  devices: 'M10 16H2V4h16v3M5 20h5M8 16v4M14 10h8v11h-8zM17 18h2',
  share: 'M5 11v10h14V11m-7 3V3M7 8l5-5 5 5'
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export function mountPageControls() {
  for (const [id, name] of Object.entries({
    'archive-add': 'add', 'share-search': 'share', 'refresh-search': 'refresh',
    'rating-retry': 'refresh', 'clear-shelf': 'close', 'filter-issues': 'filter'
  })) document.getElementById(id)?.prepend(icon(name));

  const banner = document.getElementById('connection');
  const connection = offline => {
    banner.replaceChildren();
    if (offline) banner.append(icon('offline'), '오프라인 · 저장된 정보는 최신 상태와 다를 수 있어요.');
  };
  connection(!navigator.onLine);
  window.addEventListener('offline', () => connection(true));
  window.addEventListener('online', () => connection(false));
  window.addEventListener('pageshow', () => connection(!navigator.onLine));
}
