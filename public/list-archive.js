import { icon } from './controls.js';
import { archivePrefix, loadArchive, saveList } from './list-archive-local.js';
import { visibleLists } from './list-archive-model.js';
import { OWNER_KEY, shelfOwner } from './shelf-local.js';

export function mountListArchive() {
  const dialog = document.querySelector('#list-archive');
  const get = id => dialog.querySelector('#' + id);
  const list = get('archive-list');
  get('archive-close').setAttribute('aria-label', '추천 리스트 닫기');
  get('archive-close').replaceChildren(icon('close'));
  const form = get('archive-form');
  const title = get('archive-title');
  const url = get('archive-url');
  const add = get('archive-add');
  const remove = get('archive-delete');
  const status = get('archive-status');
  let owner, before, signature;

  function showList(focus) {
    form.reset();
    form.hidden = true;
    get('archive-browse').hidden = false;
    before = null;
    if (focus) focus.focus();
  }
  function edit(row) {
    before = row;
    get('archive-browse').hidden = true;
    form.hidden = false;
    status.textContent = '';
    get('archive-form-heading').textContent = row ? '리스트 수정' : '리스트 추가';
    title.value = row?.item.title || '';
    url.value = row?.item.url || '';
    remove.hidden = !row;
    title.focus();
  }
  function render() {
    if (!dialog.open) return;
    if (owner !== shelfOwner()) {
      owner = shelfOwner();
      signature = undefined;
      showList(null);
      status.textContent = '';
    }
    let rows;
    try { rows = visibleLists(loadArchive(owner)); }
    catch { status.textContent = '저장된 추천 리스트를 읽지 못했어요.'; return; }
    const next = JSON.stringify(rows);
    if (signature === next) return;
    signature = next;
    const focused = list.contains(document.activeElement) && document.activeElement;
    const oldId = focused && focused.closest('li')?.dataset.id;
    list.replaceChildren(...rows.map(row => {
      const li = document.createElement('li');
      li.dataset.id = row.id;
      const link = document.createElement('a');
      link.href = row.item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.referrerPolicy = 'no-referrer';
      link.textContent = row.item.title;
      link.setAttribute('aria-label',row.item.title + ' (새 창)');
      const domain = document.createElement('small');
      domain.textContent = new URL(row.item.url).host;
      link.append(icon('external'),domain);
      const change = document.createElement('button');
      change.type = 'button';
      change.className = 'text-button';
      change.append(icon('edit'), '수정');
      change.setAttribute('aria-label',row.item.title + ' 수정');
      change.addEventListener('click', () => edit(row));
      li.append(link,change);
      return li;
    }));
    get('archive-count').textContent = rows.length + '개';
    get('archive-empty').hidden = rows.length > 0;
    if (oldId) (list.querySelector('[data-id="' + oldId + '"] ' + focused.tagName) || add).focus();
  }
  async function commit(values) {
    const originalOwner = owner;
    try {
      const id = await saveList(owner,before,values);
      if (owner !== originalOwner || !dialog.open) return;
      render();
      showList(list.querySelector('[data-id="' + id + '"] button') || add);
      status.textContent = values ? '리스트를 저장했어요.' : '리스트를 삭제했어요.';
    } catch (error) { status.textContent = error.message; }
  }

  document.querySelector('#archive-open').addEventListener('click', () => {
    owner = shelfOwner();
    signature = undefined;
    showList(null);
    status.textContent = '';
    dialog.showModal();
    render();
  });
  get('archive-close').addEventListener('click', () => dialog.close());
  add.addEventListener('click', () => edit(null));
  get('archive-cancel').addEventListener('click', () => {
    status.textContent = '';
    showList(before && list.querySelector('[data-id="' + before.id + '"] button') || add);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    void commit({title:title.value,url:url.value});
  });
  remove.addEventListener('click', () => {
    if (before && window.confirm('‘' + before.item.title + '’ 리스트를 삭제할까요?')) void commit(null);
  });
  window.addEventListener('list-archive-updated',render);
  window.addEventListener('pageshow',render);
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === OWNER_KEY || event.key.startsWith(archivePrefix)) render();
  });
}
