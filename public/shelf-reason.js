import { icon } from './controls.js';
import { loadReasons, reasonSnapshot, saveReason, shelfOwner } from './shelf-local.js';
import { REASON_LIMIT } from './shelf-replica.js';

const byId = id => document.getElementById(id);
const dialog = byId('reason-editor');
const form = byId('reason-form');
const input = byId('reason-input');
const counter = byId('reason-count');
const error = byId('reason-error');
const save = byId('reason-save');
const remove = byId('reason-delete');
const confirm = byId('reason-confirm');
const actions = byId('reason-actions');
const close = byId('reason-close');
const announcement = byId('reason-feedback');
input.maxLength = REASON_LIMIT;
close.append(icon('close'));
let editing;
let composing = false;

function syncInput() {
  counter.textContent = input.value.length + ' / ' + REASON_LIMIT;
  save.disabled = composing || !input.value.trim() || input.value.trim() === editing?.before.text;
}
function confirming(active) {
  actions.hidden = active;
  confirm.hidden = !active;
  input.readOnly = active;
  if (active) byId('reason-keep').focus();
}
function open(key, name, trigger, owner) {
  if (owner !== shelfOwner()) return;
  let before;
  try { before = reasonSnapshot(key); }
  catch { announcement.textContent = '책장을 다시 확인한 뒤 메모를 열어 주세요.'; return; }
  editing = { before, owner, trigger };
  composing = false;
  error.textContent = '';
  announcement.textContent = '';
  byId('reason-heading').textContent = before.text ? '담은 이유 수정' : '담은 이유 적기';
  byId('reason-title').textContent = name;
  input.value = before.text;
  remove.hidden = !before.text;
  confirming(false);
  syncInput();
  dialog.showModal();
  input.focus();
  input.setSelectionRange(0,0);
}
function commit(value) {
  if (!editing || composing) return;
  try {
    saveReason(editing.owner, editing.before, value);
    dialog.close();
    announcement.textContent = value ? '담은 이유를 저장했어요.' : '메모를 삭제했어요.';
  } catch (e) {
    error.textContent = e instanceof SyntaxError || e instanceof DOMException
      ? '저장된 책장을 읽을 수 없어요. 새로고침 후 다시 시도해 주세요.' : e.message;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  if (!save.disabled && confirm.hidden) commit(input.value.trim());
});
input.addEventListener('compositionstart', () => { composing = true; syncInput(); });
input.addEventListener('compositionend', () => { composing = false; syncInput(); });
input.addEventListener('input', syncInput);
input.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.isComposing || composing) return;
  event.preventDefault();
  if (!save.disabled) form.requestSubmit();
});
close.addEventListener('click', () => dialog.close());
byId('reason-cancel').addEventListener('click', () => dialog.close());
remove.addEventListener('click', () => confirming(true));
byId('reason-keep').addEventListener('click', () => { confirming(false); remove.focus(); });
byId('reason-erase').addEventListener('click', () => commit(''));
dialog.addEventListener('cancel', event => {
  if (composing || !confirm.hidden) event.preventDefault();
  if (!confirm.hidden) { confirming(false); remove.focus(); }
});
dialog.addEventListener('close', () => {
  const old = editing;
  editing = null;
  input.value = '';
  byId('reason-title').textContent = '';
  if (!old || old.owner !== shelfOwner()) return;
  // Shelf updates can replace the trigger while this dialog is open.
  const trigger = old.trigger.isConnected ? old.trigger : [...document.querySelectorAll('.shelf-book')]
    .find(row => row.dataset.bookKey === old.before.key && row.getClientRects().length)?.querySelector('[data-action="reason"]');
  const focus = trigger?.getClientRects().length ? trigger : trigger?.closest('.shelf-book')?.querySelector('summary');
  (focus || byId('shelf-title')).focus({ preventScroll:true });
});

export function readReasons() {
  if (editing && editing.owner !== shelfOwner()) dialog.close();
  try { return loadReasons(); }
  catch { return new Map(); }
}

export function reasonButton(key, name, text, owner, inMenu = false) {
  const button = document.createElement('button');
  const label = document.createElement('span');
  button.title = text ? (inMenu ? '메모 수정' : '담은 이유 전체 보기 및 수정') : '담은 이유 적기';
  label.textContent = inMenu ? button.title : text;
  button.type = 'button';
  button.className = inMenu ? 'add-reason' : 'book-reason';
  button.dataset.action = inMenu && text ? 'edit-reason' : 'reason';
  button.setAttribute('aria-label', name + ' · ' + (text ? button.title : '메모 · 담은 이유 적기'));
  button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-controls',dialog.id);
  if (!inMenu) {
    label.id = 'reason-' + (++serial);
    button.setAttribute('aria-describedby',label.id);
  }
  button.append(icon('edit'),label);
  button.addEventListener('click', () => open(key, name, button, owner));
  return button;
}
let serial = 0;
