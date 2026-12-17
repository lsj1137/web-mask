/**
 * 읽기 모드: 페이지를 분석(링크·본문·검색창)해서 각 프로그램의 원래 조작 방식으로 다시 그림
 * - 엑셀: 시트 탭(목록/본문/전체), 수식줄 = 선택 링크 표시 + 입력하면 필터
 * - 워드: 왼쪽 탐색 창(문서 검색 + 제목/페이지/결과 탭), 본문은 문서 페이지
 * - VS Code: 탐색기 트리 + 에디터, Ctrl+P 빠른 열기
 * - 공통: ↑↓ 선택, Enter 열기, Backspace 뒤로, 글자 입력 = 검색, Esc = 가짜 업무 화면
 * - 원본 페이지 위를 Shadow DOM 뷰(#qs-view)로 덮고, 클릭·입력은 원본 요소로 전달
 * - 터미널 테마는 shell.js(QsShell)가 같은 Shadow DOM을 받아 대화형 셸로 그림
 * by 임세준
 */
globalThis.QsReader = (() => {
  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'svg', 'SVG', 'IFRAME', 'CANVAS',
    'VIDEO', 'AUDIO', 'IMG', 'PICTURE', 'OBJECT', 'SELECT', 'HEAD'
  ]);
  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'number']);
  const CLICK_TARGET = 'a[href],button,[role="button"],[role="link"],[role="tab"],[onclick],summary';
  const CHROME_SEL = 'nav,header,footer,[role="navigation"],[role="banner"],[role="contentinfo"]';
  const MAX_LINES = 4000;

  let theme = null;
  let host = null;
  let shadow = null;
  let observer = null;
  let renderTimer = null;
  let lastRender = 0;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }

  // ---------- 추출 ----------
  function extract(root = document.body) {
    const lines = [];
    const displayOf = new Map();
    let cur = null;

    const display = (e) => {
      let d = displayOf.get(e);
      if (d === undefined) {
        d = getComputedStyle(e).display;
        displayOf.set(e, d);
      }
      return d;
    };

    // 텍스트가 속한 "줄" 단위 = 가장 가까운 block 계열 조상
    const blockOf = (node) => {
      let e = node.parentElement;
      while (e && e !== document.body) {
        const d = display(e);
        if (!d.startsWith('inline') && d !== 'contents') return e;
        e = e.parentElement;
      }
      return document.body;
    };

    const kindOf = (block) => {
      const h = block.closest('h1,h2,h3,h4,h5,h6');
      if (h) return h.tagName;
      return block.closest('li') ? 'LI' : '';
    };

    const flush = () => {
      if (!cur) return;
      const segs = cur.segs.filter((s) => s.text);
      if (segs.length) {
        segs[0].text = segs[0].text.replace(/^\s+/, '');
        segs[segs.length - 1].text = segs[segs.length - 1].text.replace(/\s+$/, '');
        const text = segs.map((s) => s.text).join('');
        if (text.trim()) lines.push({ kind: 'text', tag: cur.tag, segs, len: text.length });
      }
      cur = null;
    };

    const addText = (node) => {
      const text = node.nodeValue.replace(/\s+/g, ' ');
      if (!text.trim()) {
        if (cur) cur.segs.push({ text: ' ', target: null, href: '' });
        return;
      }
      const block = blockOf(node);
      if (!cur || cur.block !== block) {
        flush();
        cur = { block, tag: kindOf(block), segs: [] };
      }
      const target = node.parentElement.closest(CLICK_TARGET);
      const last = cur.segs[cur.segs.length - 1];
      if (last && last.target === target) last.text += text;
      else cur.segs.push({ text, target, href: target?.href || '' });
    };

    const visit = (node) => {
      if (lines.length > MAX_LINES) return;
      if (node.nodeType === Node.TEXT_NODE) return addText(node);
      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const e = node;
      if (e.tagName === 'BR') return flush();
      if (SKIP_TAGS.has(e.tagName) || e.id === 'qs-chrome' || e.id === 'qs-view') return;
      if (e.getAttribute('aria-hidden') === 'true') return;
      if (e.checkVisibility && !e.checkVisibility({ checkVisibilityCSS: true })) return;
      if (display(e) !== 'contents') {
        const r = e.getBoundingClientRect();
        // 스크린리더 전용 텍스트(.blind 등 1px 박스)와 화면 왼쪽 밖으로 밀어둔 요소 제외
        if ((r.width <= 1 && r.height <= 1) || r.right <= 0) return;
      }

      if (e.tagName === 'INPUT' || e.tagName === 'TEXTAREA') {
        const type = (e.getAttribute('type') || '').toLowerCase();
        if (e.tagName === 'TEXTAREA' || TEXT_INPUT_TYPES.has(type)) {
          flush();
          lines.push({ kind: 'input', el: e });
        }
        return;
      }

      for (const child of e.childNodes) visit(child);
    };

    visit(root);
    flush();
    return mergeShort(lines);
  }

  // 본문 영역 추정: 링크·메뉴 밖의 긴 글이 가장 많이 모인 컨테이너 (기사·블로그 본문)
  const CONTAINER = /^(DIV|ARTICLE|SECTION|MAIN|TD)$/;
  const NOT_CONTENT = 'a,nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"]';

  function findArticle() {
    const score = new Map();
    const count = new Map();
    const add = (e, v) => { if (e) score.set(e, (score.get(e) || 0) + v); };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = n.nodeValue.replace(/\s+/g, ' ').trim().length;
      if (len < 30) continue;
      let e = n.parentElement;
      if (!e || SKIP_TAGS.has(e.tagName) || e.closest(NOT_CONTENT)) continue;
      while (e && !CONTAINER.test(e.tagName)) e = e.parentElement;
      add(e, len);
      add(e?.parentElement, len / 2);
      if (e) count.set(e, (count.get(e) || 0) + 1);
    }
    let best = null;
    let bestScore = 0;
    for (const [e, s] of score) {
      if (s > bestScore && (!e.checkVisibility || e.checkVisibility())) {
        best = e;
        bestScore = s;
      }
    }
    // 한글 기사는 영문보다 글자 수가 적어 기준을 낮게, 대신 긴 문단이 2개 이상이어야 본문으로 인정
    return bestScore >= 250 && (count.get(best) || 0) >= 2 ? best : null;
  }

  // 메뉴처럼 짧은 줄이 연달아 나오면 한 줄로 합침 ("메일  카페  블로그 ...")
  function mergeShort(lines) {
    const out = [];
    for (const line of lines) {
      const prev = out[out.length - 1];
      const shortLine = (l) => l.kind === 'text' && !l.tag.startsWith('H') && l.len <= 12;
      if (prev && shortLine(line) && prev.kind === 'text' && !prev.tag.startsWith('H')
          && prev.lastLen <= 12 && prev.len + line.len < 70) {
        prev.segs.push({ text: '   ', target: null, href: '' }, ...line.segs);
        prev.len += line.len + 3;
        prev.lastLen = line.len;
      } else {
        out.push(line.kind === 'text' ? { ...line, lastLen: line.len } : line);
      }
    }
    return out;
  }

  // ---------- 원본 요소로 동작 전달 ----------
  function segNode(seg, cls) {
    if (!seg.target) return document.createTextNode(seg.text);
    const a = el('a', cls, seg.text);
    if (seg.href && !seg.href.startsWith('javascript:')) a.href = seg.href;
    a.addEventListener('click', (e) => {
      if (a.href && (e.ctrlKey || e.metaKey || e.shiftKey)) return; // 새 탭 열기는 브라우저 기본 동작
      e.preventDefault();
      seg.target.click();
    });
    return a;
  }

  function setNativeValue(orig, value) {
    const proto = orig instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(orig, value); // React 등 제어 컴포넌트 대응
    orig.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function submitFrom(orig) {
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    const notHandled = orig.dispatchEvent(new KeyboardEvent('keydown', opts));
    orig.dispatchEvent(new KeyboardEvent('keypress', opts));
    orig.dispatchEvent(new KeyboardEvent('keyup', opts));
    if (notHandled && orig.form) {
      if (orig.form.requestSubmit) orig.form.requestSubmit();
      else orig.form.submit();
    }
  }

  function fillSegs(parent, segs, cls) {
    segs.forEach((seg) => parent.appendChild(segNode(seg, cls)));
  }


  // ---------- 페이지 모델 ----------
  const textOf = (l) => l.segs.map((s) => s.text).join('');

  function scanLinks(lines = extract()) {
    const res = [];
    const seen = new Set();
    let dir = '';
    for (const l of lines) {
      if (l.kind !== 'text') continue;
      if (l.tag.startsWith('H')) dir = textOf(l).replace(/\//g, '·').slice(0, 40);
      for (const s of l.segs) {
        const text = s.text.trim();
        if (!s.target || !text) continue;
        const key = text + '|' + s.href;
        if (seen.has(key)) continue;
        seen.add(key);
        res.push({ key, text, target: s.target, href: s.href, dir, chrome: !!s.target.closest(CHROME_SEL) });
      }
    }
    return res;
  }

  function findSearchInput(lines = extract()) {
    const inputs = lines.filter((l) => l.kind === 'input').map((l) => l.el);
    const isSearch = (e) => e.type === 'search' || /^(q|query|keyword|search|kw)$/i.test(e.name)
      || /검색|search/i.test(e.placeholder || '') || /search/i.test(e.getAttribute('role') || '');
    return inputs.find(isSearch) || inputs[0] || null;
  }

  function pageModel() {
    const lines = extract();
    const all = scanLinks(lines);
    const main = all.filter((e) => !e.chrome);
    const article = findArticle();
    return {
      lines,
      links: main.length ? main : all, // nav/header 태그를 안 쓰는 사이트는 전체
      article,
      articleLines: article ? extract(article) : null,
      search: findSearchInput(lines)
    };
  }

  // ---------- 화면 상태 (다시 그려도 유지) ----------
  const ui = { view: null, filter: '', selKey: '', picked: false, decoy: false, palette: false };
  let lastModel = null;
  let nav = [];          // 현재 화면에서 ↑↓로 고를 수 있는 항목 [{ el, entry }]
  let sel = -1;
  let searchBox = null;  // 현재 테마의 검색 입력칸
  let scrollBox = null;  // 현재 테마의 스크롤 영역
  let onSelect = null;   // 선택 바뀔 때 테마별 처리 (엑셀 수식줄 등)

  function openEntry(entry, newTab) {
    if (newTab && entry.href && !entry.href.startsWith('javascript:')) return void window.open(entry.href, '_blank');
    if (entry.target.isConnected) entry.target.click();
    else if (entry.href) location.href = entry.href;
  }

  function searchSite(q) {
    const input = lastModel?.search;
    if (!input || !q.trim()) return false;
    setNativeValue(input, q);
    submitFrom(input);
    return true;
  }

  const matches = (text) => !ui.filter || text.toLowerCase().includes(ui.filter.toLowerCase());
  const hit = (entry) => matches(entry.text + ' ' + entry.dir);

  function shortUrl(href) {
    try {
      const u = new URL(href);
      if (!/^https?:$/.test(u.protocol)) return '';
      return u.host.replace(/^www\./, '') + (u.pathname.length > 1 ? decodeURI(u.pathname) : '');
    } catch {
      return '';
    }
  }

  // 검색어 부분 강조
  function hl(parent, text, cls = 'mk') {
    const f = ui.filter.toLowerCase();
    if (!f) return void parent.appendChild(document.createTextNode(text));
    const lower = text.toLowerCase();
    let i = 0;
    for (let j = lower.indexOf(f); j !== -1; j = lower.indexOf(f, i)) {
      parent.appendChild(document.createTextNode(text.slice(i, j)));
      parent.appendChild(el('span', cls, text.slice(j, j + f.length)));
      i = j + f.length;
    }
    parent.appendChild(document.createTextNode(text.slice(i)));
  }

  // mode: 'open' = 클릭하면 바로 열기, 'select' = 클릭 선택·더블클릭 열기(엑셀)
  function addNav(node, entry, mode = 'open') {
    const i = nav.length;
    nav.push({ el: node, entry });
    node.addEventListener('click', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) return openEntry(entry, true);
      if (mode === 'open') return openEntry(entry);
      select(i, false);
    });
    if (mode === 'select') node.addEventListener('dblclick', () => openEntry(entry));
  }

  function select(i, scroll = true) {
    if (!nav.length) return;
    nav[sel]?.el.classList.remove('sel');
    sel = ((i % nav.length) + nav.length) % nav.length;
    const item = nav[sel];
    item.el.classList.add('sel');
    ui.selKey = item.entry.key;
    if (scroll) item.el.scrollIntoView({ block: 'nearest' });
    onSelect?.(item.entry);
  }

  function setView(view) {
    ui.view = view;
    ui.decoy = false;
    if (scrollBox) scrollBox.scrollTop = 0;
    render(true);
  }

  function onFilterInput(box, extra) {
    box.addEventListener('input', () => {
      ui.filter = box.value;
      ui.picked = false;
      extra?.();
      if (scrollBox) scrollBox.scrollTop = 0;
      render(true);
    });
  }

  // ---------- 엑셀 ----------
  const COLS = 26;
  const colName = (i) => String.fromCharCode(65 + i);

  // 셀 폭(64px 단위) 추정: 한글 13px, 그 외 7px
  function cellCols(text) {
    let px = 0;
    for (const ch of text) px += ch.charCodeAt(0) > 255 ? 13 : 7;
    return Math.min(10, Math.max(1, Math.ceil((px + 8) / 64)));
  }

  function excelViews(m) {
    return [['list', '목록'], ...(m.article ? [['article', '본문']] : []), ['all', '전체']];
  }

  function renderExcel(v, m) {
    const views = excelViews(m);
    if (!views.some(([k]) => k === ui.view)) ui.view = m.article ? 'article' : 'list';

    // 수식줄: 평소엔 선택한 링크를 =HYPERLINK 로 표시, 입력하면 필터
    const fbar = el('div', 'fbar');
    const name = el('div', 'name', 'A1');
    const box = el('input', 'fin');
    box.spellcheck = false;
    fbar.append(name, el('div', 'fx', 'fx'), box);
    box.addEventListener('focus', () => { box.value = ui.filter; });
    box.addEventListener('blur', () => { if (nav[sel]) onSelect(nav[sel].entry); });
    onFilterInput(box);

    const cols = el('div', 'cols');
    cols.appendChild(el('span', 'corner'));
    for (let i = 0; i < COLS; i++) cols.appendChild(el('span', '', colName(i)));

    const grid = el('div', 'grid');
    let rowNo = 0;
    const row = (cells, cls) => {
      const r = el('div', 'row' + (cls ? ' ' + cls : ''));
      r.appendChild(el('span', 'n', String(++rowNo)));
      cells.forEach((c) => r.appendChild(c));
      grid.appendChild(r);
      return r;
    };
    const cell = (span, text, cls) => {
      const c = el('div', 'c' + (cls ? ' ' + cls : ''), text);
      c.style.width = span * 64 + 'px';
      return c;
    };

    if (ui.decoy) {
      excelDecoy(row, cell);
    } else if (ui.view === 'list') {
      row([cell(1, 'No', 'h r'), cell(2, '분류', 'h'), cell(7, '제목', 'h'), cell(4, '주소', 'h')], 'hdr');
      m.links.filter(hit).forEach((e, i) => {
        const title = cell(7, '', 't');
        hl(title, e.text);
        const r = row([cell(1, String(i + 1), 'r'), cell(2, e.dir, 'm'), title, cell(4, shortUrl(e.href), 'm')]);
        r.dataset.ref = 'C' + rowNo;
        addNav(r, e, 'select');
      });
    } else {
      const lines = ui.view === 'article' ? m.articleLines : m.lines;
      for (const l of lines) {
        if (l.kind !== 'text' || !matches(textOf(l))) continue;
        const c = cell(cellCols(textOf(l)), '', 'w' + (l.tag.startsWith('H') ? ' b' : ''));
        fillSegs(c, l.segs);
        row([c]);
      }
    }
    for (let i = 0; i < 40; i++) row([]);

    const sheets = el('div', 'sheets');
    const tabs = ui.decoy ? [['', 'Sheet1'], ['', '실적집계'], ['', '부서별']] : views;
    tabs.forEach(([k, label], i) => {
      const t = el('span', (ui.decoy ? i === 0 : k === ui.view) ? 'on' : '', label);
      if (k) t.addEventListener('click', () => setView(k));
      sheets.appendChild(t);
    });
    sheets.appendChild(el('span', 'plus', '⊕'));
    sheets.appendChild(el('span', 'stat', !ui.decoy && ui.view === 'list' ? `준비     개수: ${nav.length}` : '준비'));

    onSelect = (entry) => {
      name.textContent = nav[sel]?.el.dataset.ref || 'A1';
      if (shadow.activeElement !== box) box.value = `=HYPERLINK("${entry.href || ''}","${entry.text}")`;
    };
    v.append(fbar, cols, grid, sheets);
    searchBox = box;
    scrollBox = grid;
  }

  function excelDecoy(row, cell) {
    let seed = 7;
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    row([cell(2, '부서', 'h'), ...['10월', '11월', '12월', '합계', '전년비'].map((t) => cell(2, t, 'h r'))], 'hdr');
    ['영업1팀', '영업2팀', '마케팅팀', '개발팀', '운영팀', '재무팀', '구매팀', '품질팀'].forEach((d) => {
      const vals = [0, 1, 2].map(() => Math.round(800 + rnd() * 4200));
      const sum = vals.reduce((a, b) => a + b, 0);
      row([cell(2, d), ...vals.map((x) => cell(2, x.toLocaleString(), 'r')),
        cell(2, sum.toLocaleString(), 'r b'), cell(2, (rnd() * 30 - 10).toFixed(1) + '%', 'r')]);
    });
  }

  // ---------- 워드 ----------
  function wordViews(m) {
    return ['heads', ...(m.article ? ['pages'] : [])];
  }

  function renderWord(v, m) {
    if (ui.filter) ui.view = 'results';
    else if (!wordViews(m).includes(ui.view)) ui.view = m.article ? 'pages' : 'heads';

    const pane = el('div', 'pane');
    pane.appendChild(el('div', 'ptitle', '탐색'));
    const box = el('input', 'psearch');
    box.placeholder = '문서 검색';
    box.spellcheck = false;
    box.value = ui.filter;
    onFilterInput(box);
    pane.appendChild(box);

    const ptabs = el('div', 'ptabs');
    [['heads', '제목'], ['pages', '페이지'], ['results', '결과']].forEach(([k, label]) => {
      if (k === 'pages' && !m.article) return;
      const t = el('span', ui.view === k ? 'on' : '', label);
      t.addEventListener('click', () => {
        if (k === 'results') return void box.focus();
        ui.filter = '';
        setView(k);
      });
      ptabs.appendChild(t);
    });
    pane.appendChild(ptabs);

    const plist = el('div', 'plist');
    pane.appendChild(plist);
    const doc = el('div', 'doc');
    const page = el('div', 'page');
    doc.appendChild(page);

    const outline = (text, target) => {
      const item = el('div', '', text);
      item.addEventListener('click', () => target.scrollIntoView({ block: 'start' }));
      plist.appendChild(item);
    };

    if (ui.decoy) {
      wordDecoy(page, outline);
    } else if (ui.view === 'pages') {
      for (const l of m.articleLines) {
        if (l.kind !== 'text') continue;
        const head = l.tag.startsWith('H');
        const node = el(head ? 'h2' : 'p', l.tag === 'LI' ? 'li' : '');
        fillSegs(node, l.segs);
        page.appendChild(node);
        if (head) outline(textOf(l), node);
      }
    } else {
      const list = m.links.filter(ui.view === 'results' ? hit : () => true);
      let dir = null;
      let ol = null;
      for (const e of list) {
        if (e.dir !== dir || !ol) {
          dir = e.dir;
          if (dir) {
            const h = el('h2', '', dir);
            page.appendChild(h);
            outline(dir, h);
          }
          ol = el('ol');
          page.appendChild(ol);
        }
        const li = el('li');
        hl(li, e.text);
        const u = shortUrl(e.href);
        if (u) li.appendChild(el('span', 'u', u));
        ol.appendChild(li);
        addNav(li, e);
      }
      if (!list.length) {
        page.appendChild(el('p', 'empty', ui.filter
          ? `"${ui.filter}"에 대한 결과가 없습니다. Enter를 누르면 사이트에서 검색합니다.` : '내용이 없습니다.'));
      }
    }

    v.append(pane, doc);
    searchBox = box;
    scrollBox = doc;
  }

  function wordDecoy(page, outline) {
    const parts = [
      ['h1', '2026년 12월 3주차 주간업무보고'],
      ['p', '작성: 운영팀   |   보고일: 매주 금요일'],
      ['h2', '1. 금주 실적'],
      ['p', '• 4분기 실적 집계 1차 완료 (부서별 데이터 검증 중)'],
      ['p', '• 운영 시스템 정기 점검 및 배치 작업 결과 확인'],
      ['p', '• 협력사 계약 갱신 관련 검토 회의 진행 (12/15)'],
      ['h2', '2. 차주 계획'],
      ['p', '• 실적 집계 최종본 확정 및 보고서 작성'],
      ['p', '• 연말 결산 일정에 맞춘 데이터 마감 준비'],
      ['p', '• 신규 요청 건 우선순위 검토 및 일정 협의'],
      ['h2', '3. 이슈 및 협조 요청'],
      ['p', '• 결산 데이터 마감일 조정 필요 여부 관련 재무팀 협의 요청'],
      ['p', '• 특이사항 없음']
    ];
    for (const [tag, text] of parts) {
      const node = el(tag, '', text);
      page.appendChild(node);
      if (tag !== 'p') outline(text, node);
    }
  }

  // ---------- VS Code ----------
  function vscodeViews(m) {
    return [...(m.article ? ['readme'] : []), 'links', 'all'];
  }

  const VSCODE_FILES = { readme: 'README.md', links: 'links.md', all: 'page.txt' };

  function renderVscode(v, m) {
    if (!vscodeViews(m).includes(ui.view)) ui.view = m.article ? 'readme' : 'links';
    const file = ui.decoy ? 'OrderService.java' : VSCODE_FILES[ui.view];

    const tbar = el('div', 'tbar');
    ['파일', '편집', '선택', '보기', '이동', '실행', '터미널', '도움말'].forEach((t) => tbar.appendChild(el('span', '', t)));
    tbar.appendChild(el('span', 'ttl', `${file} - core-api - Visual Studio Code`));

    const body = el('div', 'body');
    const act = el('div', 'act');
    ['⎘', '⌕', '⑂', '▷', '⊞'].forEach((t, i) => act.appendChild(el('div', i === 0 ? 'on' : '', t)));

    const side = el('div', 'side');
    side.append(el('div', 'shead', '탐색기'), el('div', 'sroot', '▾ CORE-API'));
    const tree = el('div', 'tree');
    side.appendChild(tree);
    const fileRow = (name, indent, cls, onClick) => {
      const r = el('div', cls);
      r.style.paddingLeft = indent + 'px';
      if (cls !== 'dir') r.appendChild(el('span', 'ic', name.endsWith('.java') ? 'J' : name.endsWith('.md') ? 'M↓' : '≡'));
      r.appendChild(document.createTextNode(name));
      if (onClick) r.addEventListener('click', onClick);
      tree.appendChild(r);
      return r;
    };

    const ed = el('div', 'ed');
    const etabs = el('div', 'etabs');
    etabs.appendChild(el('span', 'on', file));
    const crumb = el('div', 'crumb', ui.decoy
      ? 'core-api › src › main › java › com › example › core › order › OrderService.java'
      : `core-api › docs › ${file}`);
    const code = el('div', 'code');
    ed.append(etabs, crumb, code);

    const lines = [];
    const sp = (cls, text) => el('span', cls, text);
    const push = (...nodes) => lines.push(nodes);

    if (ui.decoy) {
      vscodeDecoy(push, sp, fileRow);
    } else {
      Object.entries(VSCODE_FILES).forEach(([k, name]) => {
        if (!vscodeViews(m).includes(k)) return;
        fileRow(name, 20, k === ui.view ? 'open' : '', () => setView(k));
      });
      let dir = null;
      for (const e of m.links) {
        if (e.dir !== dir) {
          dir = e.dir;
          if (dir) fileRow('▾ ' + dir, 12, 'dir');
        }
        const r = el('div', 'file');
        r.style.paddingLeft = (dir ? 30 : 20) + 'px';
        r.append(el('span', 'ic', '◆'), e.text);
        tree.appendChild(r);
        addNav(r, e);
      }

      if (ui.view === 'readme' || ui.view === 'all') {
        const src = ui.view === 'readme' ? m.articleLines : m.lines;
        for (const l of src) {
          if (l.kind !== 'text') continue;
          if (l.tag.startsWith('H')) {
            push(sp('mh', '## ' + textOf(l)));
            push();
            continue;
          }
          const nodes = [];
          for (const s of l.segs) {
            if (!s.target || ui.view === 'all') {
              nodes.push(segNode(s));
              continue;
            }
            const a = segNode({ ...s, text: '[' + s.text.trim() + ']' }, 'ml');
            nodes.push(a);
            const u = shortUrl(s.href);
            if (u) nodes.push(sp('mu', `(${u})`));
          }
          push(...nodes);
          if (ui.view === 'readme' && l.len > 60) push();
        }
      } else {
        push(sp('mh', '# Links'));
        push();
        let d = '';
        for (const e of m.links) {
          if (e.dir !== d) {
            d = e.dir;
            push();
            if (d) push(sp('mh', '## ' + d));
          }
          const a = el('a', 'ml', `[${e.text}]`);
          a.addEventListener('click', (ev) => {
            ev.preventDefault();
            openEntry(e, ev.ctrlKey || ev.metaKey);
          });
          const u = shortUrl(e.href);
          push(document.createTextNode('- '), a, ...(u ? [sp('mu', `(${u})`)] : []));
        }
      }
    }

    lines.forEach((nodes, i) => {
      const r = el('div', 'ln');
      r.appendChild(el('span', 'no', String(i + 1)));
      const t = el('span', 'tx');
      nodes.forEach((n) => t.appendChild(n));
      r.appendChild(t);
      code.appendChild(r);
    });

    body.append(act, side, ed);
    v.append(tbar, body);
    scrollBox = code;

    // Ctrl+P 빠른 열기: 여는 동안은 목록 항목만 ↑↓ 대상
    if (ui.palette && !ui.decoy) {
      nav = [];
      const pal = el('div', 'pal');
      const box = el('input');
      box.placeholder = '이름으로 파일 검색 (Enter: 열기, 결과 없으면 사이트 검색)';
      box.spellcheck = false;
      box.value = ui.filter;
      onFilterInput(box);
      pal.appendChild(box);
      m.links.filter(hit).slice(0, 15).forEach((e) => {
        const item = el('div');
        hl(item, e.text);
        if (e.dir) item.appendChild(el('span', 'u', e.dir));
        pal.appendChild(item);
        addNav(item, e);
      });
      v.appendChild(pal);
      searchBox = box;
    }
  }

  function vscodeDecoy(push, sp, fileRow) {
    fileRow('▾ src/main/java', 12, 'dir');
    ['OrderController.java', 'OrderService.java', 'OrderRepository.java', 'OrderMapper.java'].forEach((n) =>
      fileRow(n, 30, n === 'OrderService.java' ? 'open' : ''));
    fileRow('application.yml', 20, '');
    fileRow('README.md', 20, '');
    const t = (s) => document.createTextNode(s);
    push(sp('mh', 'package'), t(' com.example.core.order;'));
    push();
    push(sp('mh', 'import'), t(' java.util.List;'));
    push(sp('mh', 'import'), t(' org.springframework.stereotype.Service;'));
    push(sp('mh', 'import'), t(' org.springframework.transaction.annotation.Transactional;'));
    push();
    push(sp('mu', '@Service'));
    push(sp('mh', 'public class'), t(' '), sp('ml', 'OrderService'), t(' {'));
    push();
    push(t('    '), sp('mh', 'private final'), t(' '), sp('ml', 'OrderRepository'), t(' orderRepository;'));
    push();
    push(t('    '), sp('mu', '@Transactional(readOnly = true)'));
    push(t('    '), sp('mh', 'public'), t(' '), sp('ml', 'List<OrderDto>'), t(' findOrders('), sp('ml', 'OrderSearch'), t(' cond) {'));
    push(t('        '), sp('mh', 'return'), t(' orderRepository.search(cond).stream()'));
    push(t('                .map(OrderDto::from)'));
    push(t('                .toList();'));
    push(t('    }'));
    push();
    push(t('    '), sp('mu', '@Transactional'));
    push(t('    '), sp('mh', 'public void'), t(' confirm('), sp('ml', 'Long'), t(' orderId) {'));
    push(t('        '), sp('ml', 'Order'), t(' order = orderRepository.findById(orderId)'));
    push(t('                .orElseThrow(() -> '), sp('mh', 'new'), t(' '), sp('ml', 'IllegalArgumentException'), t('('), sp('mu', '"order not found"'), t('));'));
    push(t('        order.confirm();'));
    push(t('    }'));
    push(t('}'));
  }

  const RENDER = { excel: renderExcel, word: renderWord, vscode: renderVscode };
  const VIEWS = {
    excel: (m) => excelViews(m).map(([k]) => k),
    word: wordViews,
    vscode: vscodeViews
  };

  const VIEW_CSS = {
    common: `
      .v { position: absolute; inset: 0; overflow: hidden; box-sizing: border-box; }
      a { color: inherit; text-decoration: none; cursor: pointer; }
      a:hover { text-decoration: underline; }
      input { font: inherit; color: inherit; border: none; outline: none; background: transparent; }
      ::-webkit-scrollbar { width: 14px; height: 14px; background: var(--qs-bg); }
      ::-webkit-scrollbar-thumb { background: var(--qs-scroll, #c1c1c1); border: 3px solid var(--qs-bg); }
    `,
    excel: `
      .v { display: flex; flex-direction: column; background: #fff; color: #000;
           font: 13px/20px Calibri, "맑은 고딕", "Malgun Gothic", sans-serif; }
      .fbar { flex: none; display: flex; align-items: center; height: 24px; border-bottom: 1px solid #d4d4d4; }
      .name { width: 70px; padding: 0 6px; border-right: 1px solid #d4d4d4; font-size: 12px; box-sizing: border-box; }
      .fx { width: 30px; text-align: center; color: #777; font-style: italic; border-right: 1px solid #d4d4d4; }
      .fin { flex: 1; height: 22px; padding: 0 6px; }
      .cols { flex: none; display: flex; height: 20px; overflow: hidden; background: #f3f3f3; color: #444;
              font-size: 12px; border-bottom: 1px solid #c6c6c6; }
      .cols span { flex: 0 0 64px; box-sizing: border-box; text-align: center; border-right: 1px solid #d4d4d4; }
      .cols .corner { flex-basis: 40px; }
      .grid { flex: 1; overflow: auto; background-color: #fff;
              background-image: linear-gradient(#e1e1e1 1px, transparent 1px), linear-gradient(90deg, #e1e1e1 1px, transparent 1px);
              background-size: 64px 20px; background-position: 39px 0; background-attachment: local; }
      .row { display: flex; min-height: 20px; }
      .row:not(.hdr) .c { cursor: cell; }
      .n { flex: 0 0 40px; background: #f3f3f3; color: #444; text-align: center; font-size: 12px; user-select: none;
           box-shadow: inset 0 -1px 0 #d4d4d4, inset -1px 0 0 #c6c6c6; }
      .c { flex: none; box-sizing: border-box; padding: 0 4px; background: #fff; white-space: nowrap; overflow: hidden;
           text-overflow: ellipsis; box-shadow: inset 0 1px 0 #e1e1e1, inset -1px 0 0 #e1e1e1; }
      .c.w { white-space: normal; word-break: break-all; }
      .c.h { font-weight: bold; background: #f2f2f2; }
      .c.r { text-align: right; } .c.m { color: #595959; } .c.b { font-weight: bold; }
      .row.sel .n { background: #d2d2d2; color: #217346; font-weight: bold; box-shadow: inset -2px 0 0 #217346; }
      .row.sel .c { background: #e9f3ed; }
      .row.sel .c.t { box-shadow: inset 0 0 0 2px #217346; }
      .mk { background: #fff2a8; }
      .sheets { flex: none; display: flex; height: 24px; background: #f3f3f3; border-top: 1px solid #d4d4d4;
                font-size: 12px; color: #444; user-select: none; white-space: pre; }
      .sheets span { display: flex; align-items: center; padding: 0 14px; cursor: pointer; }
      .sheets span.on { background: #fff; color: #217346; font-weight: bold; box-shadow: inset 0 -2px 0 #217346; }
      .sheets .plus { color: #777; }
      .sheets .stat { margin-left: auto; cursor: default; }
    `,
    word: `
      .v { display: flex; background: #e9e9e9; color: #222; font: 14px/1.6 "맑은 고딕", "Malgun Gothic", Calibri, sans-serif; }
      .pane { flex: 0 0 260px; display: flex; flex-direction: column; min-height: 0; background: #fff;
              border-right: 1px solid #d6d6d6; font-size: 13px; }
      .ptitle { padding: 10px 14px 6px; font-size: 16px; }
      .psearch { margin: 0 14px 8px; padding: 3px 8px; border: 1px solid #c8c8c8; }
      .psearch:focus { border-color: #185abd; }
      .ptabs { display: flex; gap: 16px; padding: 0 14px; border-bottom: 1px solid #e1e1e1; }
      .ptabs span { padding: 4px 0; color: #444; cursor: pointer; }
      .ptabs span.on { color: #185abd; box-shadow: inset 0 -2px 0 #185abd; }
      .plist { flex: 1; overflow: auto; padding: 6px 0; }
      .plist div { padding: 2px 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
      .plist div:hover { background: #f0f0f0; }
      .doc { flex: 1; overflow: auto; padding: 24px 0 48px; }
      .page { box-sizing: border-box; width: 816px; max-width: calc(100% - 40px); min-height: 1056px; margin: 0 auto;
              padding: 72px 96px; background: #fff; word-break: keep-all;
              box-shadow: 0 0 0 1px #d6d6d6, 0 2px 6px rgba(0,0,0,.12); }
      p { margin: 0 0 8px; }
      p.li { padding-left: 18px; text-indent: -12px; }
      p.li::before { content: "•  "; }
      h1, h2 { color: #2f5496; font-weight: normal; margin: 18px 0 8px; }
      h1 { font-size: 24px; } h2 { font-size: 17px; }
      ol { margin: 0 0 8px; padding-left: 28px; }
      li { margin: 1px 0; padding: 0 4px; cursor: pointer; }
      li:hover { background: #f3f3f3; }
      li.sel { background: #cce4f7; }
      li .u { margin-left: 8px; color: #999; font-size: 12px; }
      .empty { color: #777; }
      .mk { background: #fff2a8; }
      a:hover { color: #0563c1; }
    `,
    vscode: `
      .v { display: flex; flex-direction: column; background: #1e1e1e; color: #cccccc;
           font: 13px "Segoe UI", "맑은 고딕", "Malgun Gothic", sans-serif; }
      .tbar { position: relative; flex: none; display: flex; align-items: center; gap: 12px; height: 30px; padding: 0 10px;
              background: #3c3c3c; color: #cccccc; font-size: 12px; white-space: nowrap; }
      .tbar .ttl { position: absolute; left: 50%; transform: translateX(-50%); color: #999; }
      .body { flex: 1; display: flex; min-height: 0; }
      .act { flex: 0 0 48px; display: flex; flex-direction: column; align-items: center; gap: 16px; padding-top: 10px;
             background: #333333; color: #858585; font-size: 20px; }
      .act .on { width: 100%; text-align: center; color: #ffffff; box-shadow: inset 2px 0 0 #ffffff; }
      .side { flex: 0 0 260px; display: flex; flex-direction: column; min-height: 0; background: #252526; }
      .shead { padding: 10px 20px; font-size: 11px; letter-spacing: .5px; }
      .sroot { padding: 2px 8px; font-size: 11px; font-weight: bold; }
      .tree { flex: 1; overflow: auto; }
      .tree div { height: 22px; line-height: 22px; padding-right: 8px; white-space: nowrap; overflow: hidden;
                  text-overflow: ellipsis; cursor: pointer; }
      .tree div:hover { background: #2a2d2e; }
      .tree .open { background: #37373d; }
      .tree .sel { background: #04395e; outline: 1px solid #007fd4; outline-offset: -1px; }
      .tree .ic { display: inline-block; width: 22px; color: #519aba; font-size: 11px; }
      .ed { flex: 1; display: flex; flex-direction: column; min-width: 0; }
      .etabs { flex: none; display: flex; height: 35px; background: #252526; }
      .etabs span { display: flex; align-items: center; padding: 0 16px; background: #1e1e1e; color: #ffffff; }
      .crumb { flex: none; height: 22px; line-height: 22px; padding-left: 16px; color: #a9a9a9; font-size: 12px; }
      .code { flex: 1; overflow: auto; font: 13px/19px Consolas, "D2Coding", monospace; }
      .ln { display: flex; }
      .ln:hover { background: #2a2d2e; }
      .no { flex: 0 0 56px; box-sizing: border-box; padding-right: 24px; text-align: right; color: #858585; user-select: none; }
      .tx { flex: 1; padding-right: 24px; white-space: pre-wrap; word-break: break-all; color: #d4d4d4; }
      .mh { color: #569cd6; font-weight: bold; } .ml { color: #4ec9b0; } .mu { color: #ce9178; }
      .pal { position: absolute; top: 34px; left: 50%; z-index: 5; width: 600px; max-width: 80%; padding: 4px;
             transform: translateX(-50%); background: #252526; border: 1px solid #454545; box-shadow: 0 0 8px rgba(0,0,0,.6); }
      .pal input { width: 100%; box-sizing: border-box; padding: 4px 6px; background: #3c3c3c; border: 1px solid #007fd4; }
      .pal div { padding: 3px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; }
      .pal div:hover { background: #2a2d2e; }
      .pal div.sel { background: #04395e; }
      .pal .u { margin-left: 10px; color: #8b8b8b; font-size: 12px; }
      .mk { color: #2aaaff; font-weight: bold; }
    `
  };

  // ---------- 그리기·갱신 ----------
  function render(useCache) {
    if (!shadow || !RENDER[theme]) return;
    lastRender = Date.now();
    const m = useCache && lastModel ? lastModel : (lastModel = pageModel());
    const hadFocus = !!searchBox && shadow.activeElement === searchBox;
    const caret = hadFocus ? searchBox.selectionStart : 0;
    const top = scrollBox ? scrollBox.scrollTop : 0;

    nav = [];
    sel = -1;
    searchBox = null;
    scrollBox = null;
    onSelect = null;

    const style = el('style');
    style.textContent = VIEW_CSS.common + VIEW_CSS[theme];
    const v = el('div', 'v');
    RENDER[theme](v, m);
    shadow.replaceChildren(style, v);

    if (scrollBox) scrollBox.scrollTop = top;
    const keep = nav.findIndex((n) => n.entry.key === ui.selKey);
    if (keep >= 0) select(keep, false);
    if ((hadFocus || ui.palette) && searchBox) {
      searchBox.focus({ preventScroll: true });
      searchBox.setSelectionRange(caret, caret);
    }
  }

  // 페이지가 계속 바뀌는 사이트(뉴스 롤링 등) 대비 최소 1.5초 간격으로만 다시 그림
  function scheduleRender() {
    if (renderTimer) return;
    const wait = Math.max(300, 1500 - (Date.now() - lastRender));
    renderTimer = setTimeout(() => {
      renderTimer = null;
      if (!shadow) return;
      if (shadow.activeElement && shadow.activeElement.tagName === 'INPUT') return scheduleRender(); // 입력 중엔 보류
      render();
    }, wait);
  }

  // 터미널은 출력이 쌓이는 로그라 다시 그리지 않고, 셸이 주소 변경만 감지
  function onMutation() {
    if (theme === 'terminal') QsShell.onMutation();
    else scheduleRender();
  }

  // ---------- 키 입력 (엑셀·워드·VS Code 공통) ----------
  function focusSearch() {
    if (theme === 'vscode' && !ui.palette) {
      ui.palette = true;
      ui.filter = '';
      render(true);
    }
    searchBox?.focus({ preventScroll: true });
  }

  function cycleView(dir) {
    const views = VIEWS[theme](lastModel);
    const i = views.indexOf(ui.view);
    ui.filter = '';
    setView(views[(i + dir + views.length) % views.length]);
  }

  function onKey(e) {
    if (!shadow || !RENDER[theme]) return;
    e.stopPropagation(); // 가려진 원본 사이트의 단축키 차단 (브라우저 단축키는 그대로)
    const k = e.key;
    const inBox = !!searchBox && e.composedPath()[0] === searchBox;
    const mod = e.ctrlKey || e.metaKey || e.altKey;

    // Esc 는 한글 입력 상태(keyCode 229)여도 처리 → 조합 검사보다 먼저
    if (k === 'Escape' || e.code === 'Escape') {
      e.preventDefault();
      // 팝업·검색어가 있으면 그것부터 닫고, 없으면 가짜 업무 화면 전환
      if (ui.palette) ui.palette = false;
      else if (!(inBox && ui.filter)) ui.decoy = !ui.decoy;
      ui.filter = '';
      searchBox?.blur();
      return render(true);
    }
    if (e.isComposing || e.keyCode === 229) return; // 한글 조합 중
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      if (!nav.length) return;
      e.preventDefault();
      if (inBox) ui.picked = true;
      const d = k === 'ArrowDown' ? 1 : -1;
      return select(sel < 0 ? (d > 0 ? 0 : -1) : sel + d);
    }
    if (k === 'Enter') {
      if (inBox) {
        e.preventDefault();
        if (ui.picked && nav[sel]) return openEntry(nav[sel].entry);
        if (ui.palette && nav.length) return openEntry((nav[sel] || nav[0]).entry);
        if (searchSite(searchBox.value)) return;
        searchBox.blur();
        if (nav.length) select(0);
        return;
      }
      if (nav[sel]) {
        e.preventDefault();
        openEntry(nav[sel].entry, e.ctrlKey || e.metaKey);
      }
      return;
    }
    if (inBox) return; // 나머지는 입력칸 기본 동작(타이핑)

    if (k === 'Backspace') {
      e.preventDefault();
      return history.back();
    }
    if (e.ctrlKey && (k === 'PageDown' || k === 'PageUp')) {
      e.preventDefault();
      return cycleView(k === 'PageDown' ? 1 : -1);
    }
    if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyF' || e.code === 'KeyP')) {
      e.preventDefault();
      return focusSearch();
    }
    if (scrollBox && ['PageDown', 'PageUp', 'Home', 'End', ' '].includes(k) && !mod) {
      e.preventDefault();
      const page = scrollBox.clientHeight * 0.9;
      if (k === 'Home') scrollBox.scrollTop = 0;
      else if (k === 'End') scrollBox.scrollTop = scrollBox.scrollHeight;
      else scrollBox.scrollBy(0, k === 'PageUp' ? -page : page);
      return;
    }
    // 글자를 치면 바로 검색칸으로 (keydown 중에 포커스를 옮기면 이 글자부터 검색칸에 입력됨)
    if (!mod && (k.length === 1 || k === 'Process') && !ui.decoy) focusSearch();
  }

  const util = { el, extract, findArticle, scanLinks, findSearchInput, segNode, setNativeValue, submitFrom };

  function start(nextTheme) {
    const prev = theme;
    theme = nextTheme;
    if (!host) {
      host = el('div');
      host.id = 'qs-view';
      shadow = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
      window.addEventListener('keydown', onKey, true);
    }
    if (!observer) {
      observer = new MutationObserver(onMutation);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    if (theme === 'terminal') {
      if (prev !== 'terminal') QsShell.start(shadow, util);
      return;
    }
    if (prev === 'terminal') QsShell.stop();
    if (prev !== theme) Object.assign(ui, { view: null, filter: '', picked: false, decoy: false, palette: false });
    render();
  }

  function stop() {
    if (theme === 'terminal') QsShell.stop();
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(renderTimer);
    renderTimer = null;
    window.removeEventListener('keydown', onKey, true);
    host?.remove();
    host = null;
    shadow = null;
    theme = null;
    nav = [];
    searchBox = null;
    scrollBox = null;
    lastModel = null;
  }

  return { start, stop };
})();
