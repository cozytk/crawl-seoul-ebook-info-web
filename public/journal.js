import { consumeJournalSelection } from './journal-link.js';
import { normalizeIsbn } from './book-identity.js';
import { loadShelf } from './shelf-local.js';
import { shelfBook, readingStatus } from './shelf-books.js';
import { entryCount, label, matchesEntry, matchingBooks, MAX_BYTES, previewImport,
  isMillieLocator, visibleLocation, resolveJournalBook, saveEntry, sources, statuses } from './journal-model.js';
import { openJournal, snapshot } from './journal-store.js';

const $ = id => document.getElementById(id);
const value = id => $(id).value;
function el(tag,text,css) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (css) node.className = css;
  return node;
}
function button(text,action) {
  const b = el('button',text);
  b.type = 'button';
  b.onclick = action;
  return b;
}
const today = () => {
  const now = new Date();
  return new Date(now - now.getTimezoneOffset()*60000).toISOString().slice(0,10);
};
const bookInfo = b => [statuses[b.status], b.start && b.start+' 시작', b.end && b.end+' 완독',
  sources[b.source], b.review && '검토 필요'].filter(Boolean).join(' · ');
const name = b => label(b)+' · '+sources[b.source];
let db, state, current, busy = false, filter = '';
const books = () => state.file.books;
const selected = () => books().find(b => b.id === current);
const failure = e => e instanceof DOMException ? '이 브라우저에 저장할 수 없어요. 저장 공간과 설정을 확인해 주세요.' : e.message;

async function write(file) {
  if (busy) throw Error('저장 중이에요.');
  busy = true;
  try { state = await snapshot(db,file,state.revision); }
  finally { busy = false; }
}
function replaceBook(book) {
  return write({ ...state.file, books:[book,...books().filter(b => b.id !== book.id)] });
}

function renderList() {
  const query = value('query').trim();
  const found = matchingBooks(books(),query,filter);
  $('results').textContent = found.length+'개 항목 · 기록 '+entryCount(found)+'건';
  const list = $('books');
  list.replaceChildren();
  if (!books().length) {
    list.append(el('h2','첫 구절을 남겨 보세요.'),el('p','기록 쓰기에서 책을 고르고, 복사한 구절이나 내 메모를 저장하세요. 독서 상태만 남겨도 돼요.'));
  } else if (!found.length) list.append(el('p','조건에 맞는 기록이 없어요.'));
  for (const book of found) {
    const match = query && book.entries.find(e => matchesEntry(e,query));
    const row = button('',() => openBook(book.id,match ? query : ''));
    row.className = 'book-row';
    const info = el('span','');
    info.append(el('strong',book.title),el('small',[book.author,book.edition,bookInfo(book)].filter(Boolean).join(' · ')));
    if (match) info.append(el('span',[match.quote,match.memo].filter(Boolean).join(' — '),'snippet'));
    row.append(info,el('span',book.entries.length+'건 ›','total'));
    list.append(row);
  }
}
function showList() {
  current = null;
  $('quick').hidden = false;
  $('catalog').hidden = false;
  $('detail').hidden = true;
  renderList();
}
function openBook(id,query = '') {
  current = id;
  $('quick').hidden = true;
  const book = selected();
  $('catalog').hidden = true;
  $('detail').hidden = false;
  $('selected').textContent = book.title;
  $('metadata').textContent = [book.author,!normalizeIsbn(book.edition) && book.edition,bookInfo(book)].filter(Boolean).join(' · ');
  $('within').value = query;
  renderEntries();
  $('selected').focus();
}
function renderEntries() {
  const book = selected();
  const entries = book.entries.filter(e => matchesEntry(e,value('within')));
  $('count').textContent = '기록 '+entries.length+'건';
  $('remove-book').hidden = book.entries.length > 0;
  const list = $('entries');
  list.replaceChildren();
  if (!entries.length) list.append(el('p',book.entries.length ? '검색 결과가 없어요.' : '저장한 구절과 메모가 여기에 표시돼요.'));
  for (const entry of entries) {
    const item = el('article','');
    const loc = visibleLocation(entry);
    item.append(el('small',[sources[entry.source],entry.date,loc].filter(Boolean).join(' · ')));
    if (entry.quote) item.append(el('blockquote',entry.quote));
    if (entry.memo) item.append(el('p',entry.memo,'memo'));
    const actions = el('div','','entry-actions');
    actions.append(button('수정',() => edit(book,entry)),button('삭제',async () => {
      if (busy || !confirm('이 기록의 구절과 내 메모를 삭제할까요?')) return;
      try {
        await replaceBook({ ...book, entries:book.entries.filter(e => e.id !== entry.id) });
        renderEntries();
        $('notice').textContent = '기록을 삭제했어요.';
      } catch (e) { alert(failure(e)); }
    }));
    item.append(actions);
    list.append(item);
  }
}
$('query').oninput = renderList;
$('within').oninput = renderEntries;
$('filters').onclick = event => {
  const choice = event.target.closest('[data-filter]');
  if (!choice) return;
  filter = choice.dataset.filter;
  for (const b of $('filters').children) b.setAttribute('aria-pressed',String(b === choice));
  renderList();
};
$('back').onclick = () => { showList(); $('query').focus(); };
$('quick').onclick = () => edit(selected());
$('add-note').onclick = () => edit(selected());
$('edit-book').onclick = () => edit(selected(),null,true);
$('remove-book').onclick = async () => {
  const book = selected();
  if (busy || book.entries.length || !confirm('이 책의 독서 상태와 날짜를 삭제할까요? 내 책장의 책은 그대로 남아요.')) return;
  try {
    await write({ ...state.file, books:books().filter(b => b.id !== book.id) });
    showList();
    $('notice').textContent = '독서 기록에서 책을 삭제했어요.';
  } catch (e) { alert(failure(e)); }
};

// A shelf book is copied only on Save. No journal data flows back to the shelf.
let editing, bookOnly, fixedBook, choices, initial, editSession = 0;
function shelfChoice(value) {
  const book = shelfBook(value);
  const status = readingStatus(value);
  return { title:book.title, author:book.author || '', edition:book.isbn || '', source:'shelf',
    status:Object.hasOwn(statuses,status) ? status : 'unknown', review:!book.isbn };
}
function chooseBook() {
  const book = fixedBook || choices.get(value('which'));
  const manual = !fixedBook && value('which') === 'new';
  $('identity').hidden = !(manual || bookOnly);
  $('title').required = !$('identity').hidden;
  for (const id of ['title','author','edition']) $(id).disabled = $('identity').hidden;
  for (const id of ['title','author','edition','start','end']) $(id).value = book?.[id] || '';
  $('state').value = book?.status || 'unknown';
  $('review').checked = book?.review || false;
  $('progress').open = bookOnly || manual;
  updateDates();
}
function updateDates() {
  $('end-line').hidden = $('end').disabled = value('state') !== 'read';
}
function edit(book,entry = null,info = false) {
  editSession++;
  editing = entry;
  bookOnly = info;
  fixedBook = book;
  $('draft').reset();
  $('editor').scrollTop = 0;
  $('edit-title').textContent = info ? '책 정보와 독서 날짜' : entry ? '기록 수정' : '기록 쓰기';
  $('writing').hidden = $('annotation').hidden = info;
  $('quote').value = entry?.quote || '';
  $('memo').value = entry?.memo || '';
  $('kind').value = entry?.kind || 'page';
  const internal = isMillieLocator(entry);
  $('location-fields').hidden = internal;
  $('location').value = internal ? '' : entry?.location || '';
  $('draft-error').textContent = $('paste-help').textContent = '';
  $('fixed-book').hidden = !fixedBook || info;
  $('fixed-title').textContent = book?.title || '';
  $('fixed-author').textContent = book?.author || '저자 정보 없음';
  $('which').disabled = $('choose').hidden = Boolean(fixedBook);
  $('which').required = !fixedBook;
  $('narrow').hidden = true;
  if (!fixedBook) populatePicker();
  chooseBook();
  initial = draftValues();
  $('editor').showModal();
  if (info) $('title').focus();
  else $('quote').focus();
}
function populatePicker() {
  const picker = $('which');
  picker.replaceChildren(new Option('책을 선택하세요',''),new Option('＋ 새 책 직접 입력','new'));
  choices = new Map();
  function group(label,items) {
    if (!items.length) return;
    const opt = document.createElement('optgroup');
    opt.label = label;
    opt.dataset.kind = items[0].id ? 'journal' : 'shelf';
    for (const item of items) {
      const key = String(choices.size);
      choices.set(key,item);
      opt.append(new Option(name(item),key));
    }
    picker.append(opt);
  }
  group('독서 기록',books());
  group('내 책장 · 별도 기록으로 추가',loadShelf().map(shelfChoice).filter(
    candidate => !resolveJournalBook(books(),candidate).id));
  picker.value = '';
  $('narrow').hidden = choices.size < 8;
}
function draftValues() {
  return JSON.stringify([...$('draft').elements].map(n => [n.value,n.checked]));
}
function cancelEdit() {
  if (!busy && (draftValues() === initial || confirm('작성 중인 내용을 버릴까요?'))) $('editor').close();
}
$('cancel-edit').onclick = cancelEdit;
$('editor').oncancel = event => { event.preventDefault(); cancelEdit(); };
$('editor').onclose = () => {
  if ($('editor').open) return;
  $('draft').reset();
  $('which').replaceChildren();
  $('fixed-title').textContent = $('fixed-author').textContent = '';
  fixedBook = editing = choices = null;
};
$('which').onchange = chooseBook;
$('narrow').oninput = () => {
  const picker = $('which');
  const query = value('narrow').trim().normalize('NFC').toLowerCase();
  // Remove non-matches from the native picker. Hidden options still appear on some phones.
  const groups = new Map([...picker.querySelectorAll('optgroup')].map(group => [group.dataset.kind,group]));
  for (const group of groups.values()) group.replaceChildren();
  for (const [key,book] of choices) {
    if (!name(book).normalize('NFC').toLowerCase().includes(query)) continue;
    const group = groups.get(book.id ? 'journal' : 'shelf');
    group.append(new Option(name(book),key));
  }
  picker.value = '';
  chooseBook();
};
$('state').onchange = updateDates;
$('paste').onclick = async () => {
  const field = $('quote');
  const manual = '입력란을 길게 눌러 붙여넣기를 선택하세요.';
  const before = editSession;
  try {
    const text = await navigator.clipboard.readText();
    if (!text || text.length+field.value.length > field.maxLength) throw Error();
    if (!$('editor').open || before !== editSession) return;
    field.setRangeText(text,field.selectionStart,field.selectionEnd,'end');
    $('paste-help').textContent = '';
  } catch {
    if (!$('editor').open || before !== editSession) return;
    $('paste-help').textContent = manual;
  }
  field.focus();
};
$('draft').onsubmit = async event => {
  event.preventDefault();
  if (busy) return;
  $('save').disabled = true;
  try {
    const prior = fixedBook || choices.get(value('which'));
    const identity = $('identity').hidden ? prior : {
      title:value('title').trim(),author:value('author').trim(),edition:value('edition').trim()
    };
    if (!identity?.title) throw Error('기록할 책을 지정해 주세요.');
    const id = prior?.id || (fixedBook && prior.source === 'local' ? 'catalog_' : '') + crypto.randomUUID();
    let book = { entries:[],source:'local',...prior,...identity,id,
      status:value('state'),start:value('start'),end:$('end').disabled ? '' : value('end'),review:$('review').checked };
    if (!fixedBook && !prior?.id && books().some(b => b.title === book.title)) {
      if (!confirm('같은 제목이 있어요. 별도 판본으로 추가할까요? 기존 기록에 이어 쓰려면 취소 후 독서 기록에서 선택하세요.')) return;
      book.review = true;
    }
    const quote = value('quote'), memo = value('memo');
    if (!bookOnly && (editing || quote.trim() || memo.trim())) {
      book = saveEntry(book,{ id:editing?.id || crypto.randomUUID(), source:editing?.source || 'local',
        quote,memo,kind:isMillieLocator(editing) ? editing.kind : value('kind'),
        location:isMillieLocator(editing) ? editing.location : value('location').trim(),date:editing?.date ?? today() });
    } else if (!bookOnly && book.status === 'unknown' && !book.start) {
      throw Error('구절, 메모 또는 독서 상태를 남겨 주세요.');
    }
    await replaceBook(book);
    $('editor').close();
    $('notice').textContent = '이 브라우저에 저장했어요.';
    openBook(book.id);
  } catch (e) {
    $('progress').open = true;
    $('draft-error').textContent = failure(e);
    $('draft-error').scrollIntoView({block:'nearest'});
  } finally { $('save').disabled = false; }
};

let preview, version = 0;
function resetPreview() {
  version++;
  preview = null;
  $('file-info').textContent = '';
  $('preview').hidden = true;
  $('sample').replaceChildren();
}
$('files').onclick = () => {
  resetPreview();
  $('file').value = '';
  $('backup').disabled = !books().length;
  $('transfer').showModal();
};
$('close-files').onclick = () => { if (!busy) $('transfer').close(); };
$('transfer').oncancel = event => { if (busy) event.preventDefault(); };
$('transfer').onclose = resetPreview;
$('file').onchange = async () => {
  resetPreview();
  const ticket = version;
  const file = $('file').files[0];
  if (!file) return;
  try {
    if (file.size > MAX_BYTES) throw Error('12MB 이하의 파일을 선택하세요.');
    const raw = await file.text();
    if (ticket !== version) return;
    preview = previewImport(state.file,JSON.parse(raw));
    const { added,skipped,conflicts } = preview;
    $('file-info').textContent = '추가 '+added.length+'개 항목 · 기록 '+entryCount(added)+'건 · 검토 '+added.filter(b=>b.review).length+
      '개 · 중복 '+skipped.length+'개 · 기존 내용과 달라 제외 '+conflicts.length+'개';
    const excluded = new Set(conflicts);
    for (const b of [...added,...conflicts]) {
      const prefix = excluded.has(b) ? '제외' : b.review ? '검토' : '추가';
      $('sample').append(el('li',prefix+' · '+name(b)+' · '+b.entries.length+'건'));
    }
    $('preview').hidden = false;
    $('apply').disabled = !added.length;
  } catch (e) {
    if (ticket === version) $('file-info').textContent = e instanceof SyntaxError ? '올바른 JSON 파일이 아니에요.' : failure(e);
  }
};
$('apply').onclick = async () => {
  if (!preview?.added.length || busy) return;
  $('file').disabled = $('apply').disabled = true;
  try {
    const count = entryCount(preview.added);
    await write(preview.next);
    $('transfer').close();
    $('notice').textContent = '기록 '+count+'건을 가져왔어요.';
    $('query').value = '';
    $('filters').firstElementChild.click();
    showList();
  } catch (e) { $('file-info').textContent = failure(e); }
  finally { $('file').disabled = $('apply').disabled = false; }
};
$('backup').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(state.file)],{type:'application/json'}));
  link.download = 'reading-'+today()+'.bookway.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),60000);
};

async function start() {
  try {
    db = await openJournal();
    state = await snapshot(db);
    showList();
    $('notice').textContent = '';
    $('files').disabled = $('quick').disabled = false;
  } catch {
    $('notice').textContent = '이 브라우저의 기록을 열 수 없어요. 저장 권한을 확인한 뒤 다시 시도해 주세요.';
    return;
  }
  const hash = location.hash;
  if (hash === '#shelf' || hash.startsWith('#write-')) {
    history.replaceState(null,'',location.pathname);
    const choice = consumeJournalSelection(hash);
    if (!choice) {
      $('notice').textContent = '선택한 책을 확인할 수 없어요. 원래 책에서 다시 열어 주세요.';
      return;
    }
    const candidate = shelfChoice(choice.shelf ?? choice.search);
    if (choice.search) candidate.source = 'local';
    const target = resolveJournalBook(books(),candidate);
    if (target.id) openBook(target.id);
    edit(target);
  }
}
start();
