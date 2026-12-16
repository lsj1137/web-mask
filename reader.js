/**
 * 읽기 모드: 페이지 본문 글자만 뽑아서 각 프로그램 화면(엑셀 시트 / 워드 문서 / 자바 코드 / 로그)으로 다시 그림
 * - 원본 페이지는 그대로 두고, 그 위를 Shadow DOM 뷰(#qs-view)로 덮음 → 사이트 CSS 영향 없음
 * - 링크·버튼 클릭과 검색창 입력은 원본 요소로 전달해서 사이트 기능은 그대로 동작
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
  const MAX_LINES = 4000;
  const LOG_BASE = Date.now() - 60000;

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

  function inputNode(orig, cls) {
    const i = el('input', cls);
    i.value = orig.value;
    i.placeholder = orig.placeholder || '';
    i.spellcheck = false;
    i.addEventListener('input', () => setNativeValue(orig, i.value));
    i.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      submitFrom(orig);
    });
    return i;
  }

  function fillSegs(parent, segs, cls) {
    segs.forEach((seg) => parent.appendChild(segNode(seg, cls)));
  }

  // ---------- 테마별 렌더러 ----------
  // 엑셀 셀 폭(64px 단위) 추정: 한글 13px, 그 외 7px
  function cellCols(text) {
    let px = 0;
    for (const ch of text) px += ch.charCodeAt(0) > 255 ? 13 : 7;
    return Math.min(10, Math.max(1, Math.ceil((px + 8) / 64)));
  }

  function renderExcel(v, lines) {
    const total = lines.length + 60;
    for (let i = 0; i < total; i++) {
      const line = lines[i];
      const row = el('div', 'row');
      row.appendChild(el('span', 'n', String(i + 1)));
      if (line) {
        const cell = el('div', 'c' + ((line.tag || '').startsWith('H') ? ' b' : ''));
        if (line.kind === 'input') {
          cell.style.width = (4 * 64) + 'px';
          cell.appendChild(inputNode(line.el, 'in'));
        } else {
          const text = line.segs.map((s) => s.text).join('');
          cell.style.width = (cellCols(text) * 64) + 'px';
          fillSegs(cell, line.segs);
        }
        row.appendChild(cell);
      }
      v.appendChild(row);
    }
  }

  function renderWord(v, lines) {
    const PER_PAGE = 34;
    let page = null;
    lines.forEach((line, i) => {
      if (i % PER_PAGE === 0) {
        page = el('div', 'page');
        v.appendChild(page);
      }
      if (line.kind === 'input') {
        const p = el('p');
        p.appendChild(inputNode(line.el, 'in'));
        page.appendChild(p);
        return;
      }
      const tag = { H1: 'h1', H2: 'h2' }[line.tag] || (line.tag.startsWith('H') ? 'h3' : 'p');
      const node = el(tag, line.tag === 'LI' ? 'li' : '');
      fillSegs(node, line.segs);
      page.appendChild(node);
    });
    if (!page) v.appendChild(el('div', 'page'));
  }

  function renderVscode(v, lines) {
    const code = [];
    const sp = (cls, text) => el('span', cls, text);
    const push = (...nodes) => code.push(nodes);

    push(sp('k', 'package'), document.createTextNode(' com.example.core.order;'));
    push();
    push(sp('k', 'import'), document.createTextNode(' java.util.List;'));
    push(sp('k', 'import'), document.createTextNode(' org.springframework.stereotype.Service;'));
    push();
    push(sp('cm', '/**'));
    push(sp('cm', ' * 주문 처리 서비스'));
    push(sp('cm', ' */'));
    push(sp('ty', '@Service'));
    push(sp('k', 'public class'), document.createTextNode(' '), sp('ty', 'OrderService'), document.createTextNode(' {'));
    push();

    for (const line of lines) {
      if (line.kind === 'input') {
        push(document.createTextNode('    '), sp('ty', 'String'), document.createTextNode(' query = '),
          sp('s', '"'), inputNode(line.el, 'in s'), sp('s', '"'), document.createTextNode(';'));
        continue;
      }
      if (line.tag.startsWith('H')) {
        push();
        const c = sp('cm', '    // ── ');
        fillSegs(c, line.segs);
        c.appendChild(document.createTextNode(' ──'));
        push(c);
        continue;
      }
      if (line.segs.some((s) => s.target)) {
        const nodes = [document.createTextNode('    '), sp('fn', 'nav'), document.createTextNode('(')];
        const parts = line.segs.filter((s) => s.text.trim());
        parts.forEach((seg, i) => {
          const s = sp('s', '"');
          s.appendChild(segNode({ ...seg, text: seg.text.trim() }));
          s.appendChild(document.createTextNode('"'));
          nodes.push(s);
          if (i < parts.length - 1) nodes.push(document.createTextNode(', '));
        });
        nodes.push(document.createTextNode(');'));
        push(...nodes);
        continue;
      }
      const c = sp('cm', '    // ');
      fillSegs(c, line.segs);
      push(c);
    }
    push(document.createTextNode('}'));

    code.forEach((nodes, i) => {
      const row = el('div', 'ln');
      row.appendChild(el('span', 'no', String(i + 1)));
      const body = el('span', 'code');
      nodes.forEach((n) => body.appendChild(n));
      row.appendChild(body);
      v.appendChild(row);
    });
  }

  const RENDER = { excel: renderExcel, word: renderWord, vscode: renderVscode };

  const VIEW_CSS = {
    common: `
      .v { position: absolute; inset: 0; overflow: auto; box-sizing: border-box; }
      a { color: inherit; text-decoration: none; cursor: pointer; }
      a:hover { text-decoration: underline; }
      input { font: inherit; color: inherit; border: none; outline: none; background: transparent; }
      ::-webkit-scrollbar { width: 14px; height: 14px; background: var(--qs-bg); }
      ::-webkit-scrollbar-thumb { background: var(--qs-scroll, #c1c1c1); border: 3px solid var(--qs-bg); }
    `,
    excel: `
      .v { background-color: #fff;
           background-image: linear-gradient(#e1e1e1 1px, transparent 1px), linear-gradient(90deg, #e1e1e1 1px, transparent 1px);
           background-size: 64px 20px; background-position: 39px 0; background-attachment: local;
           font: 13px/20px Calibri, "맑은 고딕", "Malgun Gothic", sans-serif; color: #000; }
      .row { display: flex; min-height: 20px; }
      .n { flex: 0 0 40px; background: #f3f3f3; color: #444; text-align: center; font-size: 12px;
           box-shadow: inset 0 -1px 0 #d4d4d4, inset -1px 0 0 #c6c6c6; user-select: none; }
      .c { box-sizing: border-box; padding: 0 3px; background: #fff; word-break: break-all;
           box-shadow: inset 0 1px 0 #e1e1e1, inset -1px 0 0 #e1e1e1; }
      .c.b { font-weight: bold; }
      .c:hover { box-shadow: inset 0 0 0 2px #217346; }
      .in { width: 100%; }
    `,
    word: `
      .v { background: #e9e9e9; padding: 24px 0 48px; }
      .page { box-sizing: border-box; width: 816px; max-width: calc(100% - 40px); min-height: 1056px;
              margin: 0 auto 24px; padding: 96px; background: #fff;
              box-shadow: 0 0 0 1px #d6d6d6, 0 2px 6px rgba(0,0,0,.12);
              font: 14px/1.6 "맑은 고딕", "Malgun Gothic", Calibri, sans-serif; color: #222; word-break: keep-all; }
      p { margin: 0 0 8px; }
      p.li { padding-left: 18px; text-indent: -12px; }
      p.li::before { content: "•  "; }
      h1, h2, h3 { color: #2f5496; font-weight: normal; margin: 18px 0 8px; }
      h1 { font-size: 24px; } h2 { font-size: 19px; } h3 { font-size: 16px; }
      a:hover { color: #0563c1; }
      .in { width: 60%; background: #f2f2f2; border-bottom: 1px dotted #999; padding: 2px 4px; }
    `,
    vscode: `
      .v { background: #1e1e1e; color: #d4d4d4; font: 13px/19px Consolas, "D2Coding", monospace; padding-top: 4px; }
      .ln { display: flex; }
      .ln:hover { background: #2a2d2e; }
      .no { flex: 0 0 52px; box-sizing: border-box; padding-right: 22px; text-align: right; color: #858585; user-select: none; }
      .code { flex: 1; white-space: pre-wrap; word-break: break-all; padding-right: 20px; }
      .k { color: #569cd6; } .ty { color: #4ec9b0; } .fn { color: #dcdcaa; } .s { color: #ce9178; } .cm { color: #6a9955; }
      .in { color: #ce9178; min-width: 200px; }
    `
  };

  // ---------- 마운트·갱신 ----------
  function render() {
    if (!shadow || !theme) return;
    lastRender = Date.now();
    const old = shadow.querySelector('.v');
    const scrollTop = old ? old.scrollTop : 0;

    const style = el('style');
    style.textContent = VIEW_CSS.common + VIEW_CSS[theme];
    const v = el('div', 'v');
    RENDER[theme](v, extract());

    shadow.replaceChildren(style, v);
    v.scrollTop = scrollTop;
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

  const util = { el, extract, findArticle, segNode, setNativeValue, submitFrom };

  function start(nextTheme) {
    const wasShell = theme === 'terminal';
    theme = nextTheme;
    if (!host) {
      host = el('div');
      host.id = 'qs-view';
      shadow = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }
    if (!observer) {
      observer = new MutationObserver(onMutation);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    }
    if (theme === 'terminal') {
      if (!wasShell) QsShell.start(shadow, util);
      return;
    }
    if (wasShell) QsShell.stop();
    render();
  }

  function stop() {
    if (theme === 'terminal') QsShell.stop();
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(renderTimer);
    renderTimer = null;
    host?.remove();
    host = null;
    shadow = null;
    theme = null;
  }

  return { start, stop };
})();
