/**
 * 웹페이지를 엑셀 / 워드 / VS Code 화면처럼 위장
 * - html 클래스(qs-on, qs-<테마>)로 mask.css 스타일 적용
 * - 탭 제목·파비콘 교체, 리본·행번호·상태바 오버레이 삽입
 * by 임세준
 */
(() => {
  const THEMES = {
    excel: {
      title: '2026_4분기_실적집계.xlsx - Excel',
      icon: svgIcon('#107C41', 'X'),
      tabs: ['파일', '홈', '삽입', '페이지 레이아웃', '수식', '데이터', '검토', '보기', '도움말'],
      active: 1,
      toolbar: ['A1', 'fx', '=SUMIFS(실적!$D:$D,실적!$B:$B,$B3)'],
      columns: true,
      gutter: true,
      status: ['Sheet1     실적집계     부서별     ⊕', '준비          ▦  ▣  ▤   100%']
    },
    word: {
      title: '주간보고_검토(최종).docx - Word',
      icon: svgIcon('#185ABD', 'W'),
      tabs: ['파일', '홈', '삽입', '그리기', '디자인', '레이아웃', '참조', '편지', '검토', '보기'],
      active: 1,
      toolbar: ['맑은 고딕 (본문) ▾', '10 ▾', '가', '가', '가', '≡', '≡', '≡', '표준 ▾', '간격 없음 ▾'],
      columns: false,
      gutter: false,
      status: ['1/3페이지     1,284 단어     한국어', '포커스     ▤  ▦     100%']
    },
    vscode: {
      title: 'OrderService.java - core-api - Visual Studio Code',
      icon: svgIcon('#007ACC', '{}'),
      tabs: ['OrderService.java', 'OrderRepository.java', 'application.yml'],
      active: 0,
      toolbar: ['core-api', 'src', 'main', 'java', 'OrderService.java'],
      columns: false,
      gutter: true,
      status: ['⎇ main     ⊗ 0  ⚠ 0', 'Ln 128, Col 17     Spaces: 4     UTF-8     CRLF     Java']
    },
    terminal: {
      title: 'administrator@dev-server: ~/core-api',
      icon: svgIcon('#2D2D2D', '>_'),
      tabs: ['administrator@dev-server: ~/core-api', 'PowerShell', '+'],
      active: 0,
      // 상단은 실행한 명령, 하단은 다음 입력 대기 프롬프트(마지막 빈 span = 깜빡이는 커서)
      toolbar: ['administrator@dev-server', ':~/core-api$', 'tail -f logs/app.log'],
      columns: false,
      gutter: false,
      status: ['administrator@dev-server', ':~/core-api$', '']
    }
  };

  const root = document.documentElement;
  const original = { title: null, icons: [] };
  let state = { enabled: false, theme: 'excel', reader: true };
  let titleObserver = null;

  function svgIcon(color, label) {
    const size = label.length > 1 ? 15 : 19;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">`
      + `<rect width="32" height="32" rx="5" fill="${color}"/>`
      + `<text x="16" y="23" font-family="Segoe UI,Arial" font-size="${size}" font-weight="700" fill="#fff" text-anchor="middle">${label}</text></svg>`;
    return 'data:image/svg+xml,' + encodeURIComponent(svg);
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  function colName(i) {
    const A = 65;
    return i < 26 ? String.fromCharCode(A + i) : String.fromCharCode(A + Math.floor(i / 26) - 1, A + (i % 26));
  }

  function whenReady(fn) {
    if (document.head && document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  // ---------- 탭 제목 ----------
  function swapTitle() {
    if (original.title === null) original.title = document.title;
    document.title = THEMES[state.theme].title;
    if (titleObserver) return;
    // SPA가 제목을 다시 바꾸면 원래 제목만 갱신해 두고 위장 제목으로 되돌림
    titleObserver = new MutationObserver(() => {
      const fake = THEMES[state.theme].title;
      if (document.title !== fake) {
        original.title = document.title;
        document.title = fake;
      }
    });
    titleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
  }

  function restoreTitle() {
    if (titleObserver) titleObserver.disconnect();
    titleObserver = null;
    if (original.title !== null) document.title = original.title;
    original.title = null;
  }

  // ---------- 파비콘 ----------
  function swapIcon() {
    if (!original.icons.length) {
      original.icons = [...document.querySelectorAll('link[rel~="icon"]:not(#qs-icon)')]
        .map((node) => ({ node, parent: node.parentNode }));
      original.icons.forEach(({ node }) => node.remove());
    }
    let link = document.getElementById('qs-icon');
    if (!link) {
      link = el('link');
      link.id = 'qs-icon';
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = THEMES[state.theme].icon;
  }

  function restoreIcon() {
    document.getElementById('qs-icon')?.remove();
    original.icons.forEach(({ node, parent }) => (parent || document.head).appendChild(node));
    original.icons = [];
  }

  // ---------- 리본·행번호·상태바 오버레이 ----------
  function mountChrome() {
    unmountChrome();
    const t = THEMES[state.theme];
    const box = el('div');
    box.id = 'qs-chrome';

    const top = el('div', 'qs-top');
    const tabs = el('div', 'qs-tabs');
    t.tabs.forEach((name, i) => tabs.appendChild(el('span', i === t.active ? 'on' : '', name)));
    top.appendChild(tabs);

    const toolbar = el('div', 'qs-toolbar');
    t.toolbar.forEach((text) => toolbar.appendChild(el('span', '', text)));
    top.appendChild(toolbar);

    if (t.columns) {
      const cols = el('div', 'qs-cols');
      for (let i = 0; i < 40; i++) cols.appendChild(el('span', '', colName(i)));
      top.appendChild(cols);
    }
    box.appendChild(top);

    if (t.gutter) {
      const rows = el('div', 'qs-rows');
      for (let i = 1; i <= 80; i++) rows.appendChild(el('span', '', String(i)));
      box.appendChild(rows);
    }

    const status = el('div', 'qs-status');
    t.status.forEach((text) => status.appendChild(el('span', '', text)));
    box.appendChild(status);

    root.appendChild(box);
  }

  function unmountChrome() {
    document.getElementById('qs-chrome')?.remove();
  }

  // ---------- 적용 ----------
  function apply() {
    const on = state.enabled && THEMES[state.theme];
    root.classList.remove('qs-on', 'qs-reader', ...Object.keys(THEMES).map((t) => 'qs-' + t));

    if (!on) {
      whenReady(() => {
        if (state.enabled) return;
        QsReader.stop();
        restoreTitle();
        restoreIcon();
        unmountChrome();
      });
      return;
    }

    // 클래스는 즉시 붙여서 document_start 시점부터 원래 화면이 비치지 않게 함
    root.classList.add('qs-on', 'qs-' + state.theme);
    if (state.reader) root.classList.add('qs-reader');
    whenReady(() => {
      if (!state.enabled) return;
      swapTitle();
      swapIcon();
      mountChrome();
      if (state.reader) QsReader.start(state.theme);
      else QsReader.stop();
    });
  }

  chrome.storage.local.get({ enabled: false, theme: 'excel', reader: true }, (saved) => {
    state = saved;
    apply();
  });

  // 브라우저 단축키(commands)는 OS·다른 확장과 겹치면 조용히 미등록되므로 페이지 안에서도 직접 감지
  // 한글 입력 상태에선 e.key 가 'ㅌ'이라 e.code 로 판정
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && e.shiftKey && !e.altKey && e.code === 'KeyX')) return;
    e.preventDefault();
    e.stopPropagation();
    chrome.storage.local.get({ enabled: false, toggledAt: 0 }, ({ enabled, toggledAt }) => {
      if (Date.now() - toggledAt < 500) return;
      chrome.storage.local.set({ enabled: !enabled, toggledAt: Date.now() });
    });
  }, true);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.enabled) state.enabled = changes.enabled.newValue;
    if (changes.theme) state.theme = changes.theme.newValue;
    if (changes.reader) state.reader = changes.reader.newValue;
    if (changes.enabled || changes.theme || changes.reader) apply();
  });
})();
