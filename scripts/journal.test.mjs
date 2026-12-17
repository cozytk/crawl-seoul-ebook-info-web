import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyJournal, previewImport, validate, saveEntry, matchingBooks } from '../public/journal-model.js';

const entry = { id:'row-1',source:'notion',quote:'가상 구절',memo:'<가상 메모>',date:'',kind:'page',location:'12' };
const book = { id:'case-1',title:'가상 도서',author:'',edition:'',source:'notion',
  status:'unknown',review:true,start:'',end:'',entries:[entry] };
const file = (...books) => ({ ...emptyJournal(),books });
test('dry run, repeat, edited and deleted records do not overwrite local changes',() => {
  const current = file();
  const { next } = previewImport(current,file(book));
  assert.deepEqual(current,file());
  assert.deepEqual(next,file(book));
  assert.equal(previewImport(next,file(book)).skipped.length,1);
  for (const entries of [[],[{ ...entry,memo:'edited' }]]) {
    const changed = file({ ...book,entries });
    const result = previewImport(changed,file(book));
    assert.equal(result.conflicts.length,1);
    assert.deepEqual(result.next,changed);
  }
});
test('same name is never an edition key, collisions cannot silently change a book',() => {
  const other = { ...book,id:'case-2',source:'millie',entries:[],review:false };
  const { next } = previewImport(file(book),file(other));
  assert.equal(next.books.length,2);
  assert.ok(next.books[1].review);
  assert.equal(other.review,false);
  assert.equal(previewImport(file(book),file({ ...other,entries:[entry] })).conflicts.length,1);
});
test('reject malformed files atomically, including duplicate IDs and impossible dates',() => {
  for (const change of [{start:'2026-02-29'},{end:'2026-02-01'},{start:'2026-01-02',status:'read',end:'2026-01-01'},
    { status:'__proto__' },{ title:' ' },{ id:'?' },{ reasons:[] },{ entries:[entry,entry] },
    { entries:[{...entry,quote:' ',memo:''}] },{ entries:[{...entry,quote:3}] }]) {
    assert.throws(() => previewImport(file(),file({ ...book,...change })));
  }
  assert.throws(() => validate(file(book,book)));
  assert.throws(() => validate({ format:'foreign',books:[] }));
  assert.doesNotThrow(() => validate(file({ ...book,status:'read',start:'2024-02-29',end:'' })));
});
test('memo alone, page distinctions, search and duplicate protection',() => {
  assert.throws(() => saveEntry(book,{ ...entry,id:'duplicate' }));
  const next = saveEntry(book,{ ...entry,id:'new',location:'13' });
  assert.equal(next.entries.length,2);
  const edited = saveEntry(next,{ ...entry,quote:'',memo:'Hello' });
  assert.equal(edited.entries.length,2);
  assert.equal(matchingBooks([edited],'hello','review').length,1);
  assert.equal(matchingBooks([edited],'hello','read').length,0);
  assert.equal(book.entries[0].quote,entry.quote);
});
test('large synthetic migration keeps every row on a second preview',() => {
  const incoming = file(...Array.from({length:120},(_,i)=>({
    ...book,id:'b'+i,title:'가상 도서 '+i,entries:Array.from({length:20},(_,j)=>({ ...entry,id:'e'+i+'-'+j }))
  })));
  const first = previewImport(file(),incoming);
  const second = previewImport(first.next,incoming);
  assert.equal(second.skipped.length,120);
  assert.deepEqual(first.next,incoming);
});
