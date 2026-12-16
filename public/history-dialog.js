import { icon } from './controls.js';
export function createHistoryDialog(onShelf = false) {
  const template = document.createElement('template');
  template.innerHTML = `<dialog id="history-dialog" class="sources-dialog history-dialog" aria-labelledby="history-title">
      <div class="dialog-header"><h2 id="history-title">${onShelf ? '책장 동기화' : '검색 기록 · 동기화'}</h2><button id="close-history" class="button button-quiet" type="button" autofocus>닫기</button></div>
      <div class="history-list-heading"><h3>최근 검색</h3><button id="history-clear-all" class="text-button" type="button">기록 지우기</button></div>
      <p id="history-empty">아직 검색 기록이 없어요.</p>
      <ul id="history-items"></ul>
      <details class="history-settings" id="history-settings">
        <summary>기기 연결 · 동기화</summary>
        <p>같은 코드로 책장과 검색 기록을 합쳐요. 담은 이유와 독서 상태, 필터, 추천 리스트도 동기화돼요.</p>
        <p class="history-local">평점은 이 기기에만 저장돼요. 코드를 바꾸면 해당 코드의 책장이 열려요.</p>
        <div id="history-setup">
          <button id="history-create" class="button button-primary" type="button" data-connect-control>연결 코드 만들기</button>
          <form id="history-connect" class="history-connect">
            <label for="history-code">이미 받은 연결 코드</label>
            <div class="history-actions">
              <input id="history-code" type="text" placeholder="sls1-…" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="80" required data-connect-control />
              <button type="submit" class="button" data-connect-control>연결</button>
            </div>
          </form>
        </div>
        <div id="history-connected" hidden>
          <div class="history-actions">
            <button id="history-copy" class="button" type="button">코드 복사</button>
            <button id="history-copy-link" class="button" type="button">연결 링크 복사</button>
            <button id="history-refresh" class="text-button" type="button">지금 동기화</button>
          </div>
          <label class="history-connect" hidden>연결 정보 <input id="history-secret" type="text" readonly spellcheck="false" /></label>
          <p>이 코드로 연결한 기기는 책장과 메모, 추천 리스트, 검색 기록을 읽고 변경할 수 있어요.</p>
          <button id="history-disconnect" class="text-button" type="button">이 기기 연결 해제</button>
        </div>
        <p id="history-status" role="status"></p>
      </details>
    </dialog>`;
  const dialog = template.content.firstElementChild;
  const close = dialog.querySelector('#close-history');
  close.setAttribute('aria-label', '기록과 동기화 닫기');
  close.replaceChildren(icon('close'));
  dialog.querySelector('summary').prepend(icon('devices'));
  dialog.querySelector('summary').append(icon('fold'));
  dialog.querySelector('#history-create').prepend(icon('add'));
  document.body.append(dialog);
  return dialog;
}
