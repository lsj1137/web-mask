/**
 * 터미널 테마 전용 대화형 셸: 웹페이지를 명령어로 탐색
 * - ls(링크 목록) / cat(본문) / open(열기) / grep(찾기) / search(사이트 검색) / cd(이동)
 * - 페이지 진입·주소 변경 시 본문이 있으면 cat, 없으면 ls 자동 실행
 * - 명령어 몰라도 사용 가능: ↑↓ 링크 선택 + Enter 열기, Backspace 뒤로, 아무 단어 입력 = 검색, 하단 tmux 바 클릭
 * - Esc = 메이븐 빌드 로그 위장
 * by 임세준
 */
globalThis.QsShell = (() => {
  const COMMANDS = ['ls', 'cat', 'open', 'grep', 'search', 'cd', 'back', 'forward', 'pwd', 'reload',
    'clear', 'history', 'help', 'whoami', 'build', 'exit'];
  const CHROME_SEL = 'nav,header,footer,[role="navigation"],[role="banner"],[role="contentinfo"]';
  const HISTORY_KEY = 'shellHistory';

  const CSS = `
    .v { position: absolute; inset: 0; overflow: auto; box-sizing: border-box; padding: 6px 12px 12px;
         background: #0c0c0c; color: #cccccc; font: 13px/18px "Cascadia Mono", Consolas, "D2Coding", monospace; cursor: text; }
    .o { white-space: pre-wrap; word-break: break-all; min-height: 18px; }
    .g { color: #16c60c; } .b { color: #3b78ff; } .c { color: #61d6d6; } .y { color: #f9f1a5; }
    .r { color: #e74856; } .m { color: #767676; } .w { color: #f2f2f2; } .bold { font-weight: bold; }
    .hl { color: #e74856; font-weight: bold; }
    .col { display: inline-block; width: 32ch; }
    a.sel { background: #cccccc; color: #0c0c0c; text-decoration: none; }
    .v { bottom: 20px; }
    .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 20px; display: flex; align-items: center;
           padding: 0 4px; background: #16c60c; color: #0c0c0c; font: 13px/20px "Cascadia Mono", Consolas, "D2Coding", monospace;
           white-space: pre; user-select: none; }
    .bar span { cursor: pointer; padding: 0 6px; }
    .bar span:hover { background: #0c0c0c; color: #16c60c; }
    .bar .on { font-weight: bold; }
    .bar .right { margin-left: auto; cursor: default; }
    .bar .right:hover { background: none; color: #0c0c0c; }
    a { color: inherit; text-decoration: none; cursor: pointer; }
    a:hover { color: #ffffff; text-decoration: underline; }
    .pl { display: flex; white-space: pre; }
    .pl input { flex: 1; min-width: 0; padding: 0; margin: 0; border: none; outline: none;
                background: transparent; color: #cccccc; caret-color: #cccccc; font: inherit; }
    ::-webkit-scrollbar { width: 14px; background: #0c0c0c; }
    ::-webkit-scrollbar-thumb { background: #3a3a3a; border: 3px solid #0c0c0c; }
  `;

  const BUILD_LOG = [
    ['b', '[INFO] Scanning for projects...'],
    ['b', '[INFO] '],
    ['b', '[INFO] ---------------------< com.example:core-api >----------------------'],
    ['b', '[INFO] Building core-api 3.2.1-SNAPSHOT'],
    ['b', '[INFO] --------------------------------[ war ]---------------------------------'],
    ['b', '[INFO] '],
    ['b', '[INFO] --- maven-clean-plugin:3.2.0:clean (default-clean) @ core-api ---'],
    ['b', '[INFO] Deleting /home/administrator/core-api/target'],
    ['b', '[INFO] '],
    ['b', '[INFO] --- maven-resources-plugin:3.3.1:resources (default-resources) @ core-api ---'],
    ['b', '[INFO] Copying 214 resources'],
    ['b', '[INFO] '],
    ['b', '[INFO] --- maven-compiler-plugin:3.11.0:compile (default-compile) @ core-api ---'],
    ['b', '[INFO] Changes detected - recompiling the module! :source'],
    ['b', '[INFO] Compiling 1873 source files with javac [debug target 17] to target/classes', 9000],
    ['y', '[WARNING] /home/administrator/core-api/src/main/java/com/example/core/order/OrderMapper.java: Some input files use unchecked or unsafe operations.'],
    ['y', '[WARNING] /home/administrator/core-api/src/main/java/com/example/core/order/OrderMapper.java: Recompile with -Xlint:unchecked for details.'],
    ['b', '[INFO] '],
    ['b', '[INFO] --- maven-surefire-plugin:3.1.2:test (default-test) @ core-api ---'],
    ['b', '[INFO] Tests are skipped.'],
    ['b', '[INFO] '],
    ['b', '[INFO] --- maven-war-plugin:3.4.0:war (default-war) @ core-api ---'],
    ['b', '[INFO] Packaging webapp'],
    ['b', '[INFO] Assembling webapp [core-api] in [/home/administrator/core-api/target/core-api-3.2.1-SNAPSHOT]'],
    ['b', '[INFO] Processing war project', 4000],
    ['b', '[INFO] Building war: /home/administrator/core-api/target/core-api-3.2.1-SNAPSHOT.war'],
    ['b', '[INFO] ------------------------------------------------------------------------'],
    ['g', '[INFO] BUILD SUCCESS'],
    ['b', '[INFO] ------------------------------------------------------------------------']
  ];

  let shadow = null;
  let u = null;
  let scroller = null;
  let out = null;
  let input = null;
  let promptLine = null;
  let active = false;
  let busy = false;
  let links = [];          // 마지막 ls/grep 결과 (번호 = index + 1)
  let cmdHistory = [];
  let histPos = 0;
  let histPrefix = null;   // 입력해 둔 앞글자로 기록 검색 (zsh 방식)
  let navItems = [];       // 직전 출력의 링크들 (↑↓ 선택 대상)
  let curItems = [];
  let sel = -1;
  let bar = null;
  let lastCmd = '';
  let lastHref = '';
  let idleTimer = null;
  let pendingSince = 0;

  // ---------- 출력 ----------
  function toNode(part) {
    if (part instanceof Node) return part;
    if (Array.isArray(part)) return u.el('span', part[0], part[1]);
    return document.createTextNode(String(part));
  }

  function line(...parts) {
    const d = u.el('div', 'o');
    parts.forEach((p) => d.appendChild(toNode(p)));
    out.appendChild(d);
    return d;
  }

  function promptNode() {
    const s = u.el('span');
    s.append(toNode(['g', 'administrator@dev-server']), toNode(['b', ':~/core-api']), '$ ');
    return s;
  }

  // 출력이 화면보다 길면 명령줄이 맨 위에 오게, 아니면 맨 아래로
  function settle(startEl) {
    requestAnimationFrame(() => {
      if (!scroller) return;
      const tall = scroller.scrollHeight - startEl.offsetTop > scroller.clientHeight;
      scroller.scrollTop = tall ? startEl.offsetTop - 6 : scroller.scrollHeight;
    });
  }

  function textOf(l) {
    return l.segs.map((s) => s.text).join('');
  }

  function highlight(parent, text, pattern) {
    if (!pattern) return parent.appendChild(document.createTextNode(text));
    const lower = text.toLowerCase();
    let i = 0;
    for (let j = lower.indexOf(pattern); j !== -1; j = lower.indexOf(pattern, i)) {
      parent.appendChild(document.createTextNode(text.slice(i, j)));
      parent.appendChild(u.el('span', 'hl', text.slice(j, j + pattern.length)));
      i = j + pattern.length;
    }
    parent.appendChild(document.createTextNode(text.slice(i)));
  }

  function linkNode(entry, pattern) {
    const a = u.el('a');
    highlight(a, entry.text, pattern);
    if (entry.href && !entry.href.startsWith('javascript:')) a.href = entry.href;
    a.addEventListener('click', (e) => {
      if (a.href && (e.ctrlKey || e.metaKey || e.shiftKey)) return;
      e.preventDefault();
      openEntry(entry, false);
    });
    curItems.push({ a, entry });
    return a;
  }

  // ---------- 페이지 모델 ----------
  function scanLinks() {
    const res = [];
    const seen = new Set();
    let dir = '';
    for (const l of u.extract()) {
      if (l.kind !== 'text') continue;
      if (l.tag.startsWith('H')) dir = textOf(l).replace(/\//g, '·').slice(0, 40);
      for (const s of l.segs) {
        const text = s.text.trim();
        if (!s.target || !text) continue;
        const key = text + '|' + s.href;
        if (seen.has(key)) continue;
        seen.add(key);
        res.push({ text, target: s.target, href: s.href, dir, chrome: !!s.target.closest(CHROME_SEL) });
      }
    }
    return res;
  }

  function findSearchInput() {
    const inputs = u.extract().filter((l) => l.kind === 'input').map((l) => l.el);
    const isSearch = (e) => e.type === 'search' || /^(q|query|keyword|search|kw)$/i.test(e.name)
      || /검색|search/i.test(e.placeholder || '') || /search/i.test(e.getAttribute('role') || '');
    return inputs.find(isSearch) || inputs[0] || null;
  }

  function openEntry(entry, newTab) {
    if (newTab) {
      if (!entry.href) throw new Error('새 탭으로 열 수 없는 항목입니다');
      window.open(entry.href, '_blank');
      return;
    }
    line(['m', `opening ${entry.href && !entry.href.startsWith('javascript:') ? entry.href : entry.text} ...`]);
    if (entry.target.isConnected) entry.target.click();
    else if (entry.href) location.href = entry.href;
    else throw new Error('항목이 사라졌습니다. ls 를 다시 실행하세요');
  }

  // ---------- 명령 ----------
  function ls(args) {
    const all = args.includes('-a');
    const navOnly = args.includes('nav');
    const word = args.filter((a) => !a.startsWith('-') && a !== 'nav').join(' ').toLowerCase();
    const model = scanLinks();

    let entries = model.filter((e) => (navOnly ? e.chrome : all || !e.chrome));
    if (!entries.length && !navOnly) entries = model; // nav/header 태그를 안 쓰는 사이트
    if (word) entries = entries.filter((e) => e.text.toLowerCase().includes(word));
    links = entries;

    let dir = null;
    entries.forEach((e, i) => {
      if (e.dir !== dir) {
        dir = e.dir;
        if (dir) line(['b bold', 'drwxr-xr-x  ' + dir + '/']);
      }
      line(['m', (dir ? '  ' : '') + '-rw-r--r--  '], ['c', String(i + 1).padStart(3)], '  ', linkNode(e, word));
    });
    line(['m', `total ${entries.length}`]);
  }

  function cat(args) {
    const article = args.includes('-a') ? null : u.findArticle();
    const slug = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || 'index').replace(/\.\w+$/, '');
    if (article) line(['m', `==> ${slug.slice(0, 40)}.txt <==`]);
    for (const l of u.extract(article || document.body)) {
      if (l.kind !== 'text') continue;
      const head = l.tag.startsWith('H');
      if (head) line();
      const d = line();
      if (head) d.className = 'o y bold';
      l.segs.forEach((s) => d.appendChild(s.target ? linkNode({ ...s, text: s.text }) : document.createTextNode(s.text)));
      if (article && l.len > 60) line();
    }
  }

  function grep(args) {
    const pattern = args.filter((a) => !a.startsWith('-')).join(' ').toLowerCase();
    if (!pattern) throw new Error('usage: grep <단어>');
    links = [];
    let count = 0;
    u.extract().forEach((l, i) => {
      if (l.kind !== 'text' || !textOf(l).toLowerCase().includes(pattern)) return;
      count++;
      const d = line(['g', String(i + 1)], ['c', ':']);
      for (const s of l.segs) {
        if (!s.target || !s.text.trim()) {
          highlight(d, s.text, pattern);
          continue;
        }
        const entry = { text: s.text.trim(), target: s.target, href: s.href };
        links.push(entry);
        d.append(toNode(['c', `[${links.length}]`]), linkNode(entry, pattern));
      }
    });
    if (!count) line(['m', '(no match)']);
  }

  function open(args) {
    const newTab = args.includes('-t');
    const arg = args.filter((a) => a !== '-t').join(' ');
    if (!arg) throw new Error('usage: open [-t] <번호|단어>');
    if (/^\d+$/.test(arg)) {
      const entry = links[Number(arg) - 1];
      if (!entry) throw new Error(`${arg}: 없는 번호입니다 (ls 로 확인)`);
      return openEntry(entry, newTab);
    }
    const entry = scanLinks().find((e) => e.text.toLowerCase().includes(arg.toLowerCase()));
    if (!entry) throw new Error(`${arg}: No such file or directory`);
    openEntry(entry, newTab);
  }

  function search(args) {
    const q = args.join(' ');
    if (!q) throw new Error('usage: search <검색어>');
    const target = findSearchInput();
    if (!target) throw new Error('이 페이지에는 검색창이 없습니다');
    line(['m', `searching "${q}" ...`]);
    u.setNativeValue(target, q);
    u.submitFrom(target);
  }

  const looksLikeUrl = (s) => /^https?:\/\//i.test(s) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s);

  function cd(args) {
    const arg = args.join(' ');
    if (!arg || arg === '~') return (location.href = location.origin);
    if (arg === '..' || arg === '-') return window.history.back();
    if (/^https?:\/\//i.test(arg)) return (location.href = arg);
    if (/^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(arg)) return (location.href = 'https://' + arg);
    open([arg]);
  }

  function help() {
    [
      ['↑↓  Enter  Backspace', '링크 선택 / 열기 / 뒤로'],
      ['<아무 단어>  <주소>', '사이트 검색 (검색창 없으면 페이지에서 찾기) / 주소면 이동'],
      ['ls [-a|nav] [단어]', '링크 목록 (번호 붙음, -a 메뉴 포함, nav 메뉴만)'],
      ['<번호>  open <번호|단어>', '열기   (open -t <번호> = 새 탭)'],
      ['cat [-a]', '본문 읽기 (-a = 페이지 전체)'],
      ['grep <단어>', '페이지에서 찾기'],
      ['search <검색어>', '사이트 검색창으로 검색'],
      ['cd <주소|단어|..>', '이동 (.. = 뒤로, ~ = 사이트 첫 화면)'],
      ['back  forward  reload  pwd', '브라우저 이동'],
      ['history  clear  exit', '기록 / 화면 지우기 / 위장 끄기'],
      ['Esc', '빌드 로그 위장 (clear 로 복귀)'],
      ['글자+↑↓  Tab  PgUp/PgDn  Ctrl+L', '명령 기록 / 자동완성 / 스크롤 / 지우기']
    ].forEach(([k, v]) => line(['c col', k], v));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function build() {
    busy = true;
    promptLine.style.visibility = 'hidden';
    try {
      const start = Date.now();
      for (const [cls, text, wait] of BUILD_LOG) {
        line([cls, text]);
        scroller.scrollTop = scroller.scrollHeight;
        await sleep(wait || 120 + Math.random() * 380);
        if (!active) return;
      }
      line(['b', `[INFO] Total time:  ${((Date.now() - start) / 1000).toFixed(3)} s`]);
      line(['b', `[INFO] Finished at: ${new Date().toISOString().slice(0, 19)}+09:00`]);
      line(['b', '[INFO] ------------------------------------------------------------------------']);
    } finally {
      busy = false;
      if (promptLine) promptLine.style.visibility = '';
    }
  }

  const HANDLERS = {
    ls,
    cat,
    grep,
    open,
    search,
    cd,
    help,
    build,
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    reload: () => location.reload(),
    pwd: () => line(location.href),
    whoami: () => line('administrator'),
    clear: () => out.replaceChildren(),
    history: () => cmdHistory.forEach((c, i) => line(String(i + 1).padStart(5) + '  ' + c)),
    exit: () => chrome.storage.local.set({ enabled: false })
  };

  function splitArgs(cmd) {
    return (cmd.match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"|"$/g, ''));
  }

  async function run(raw) {
    const cmd = raw.trim();
    const echoEl = line(promptNode(), raw);
    curItems = [];
    histPrefix = null;
    lastCmd = cmd.split(/\s+/)[0];
    updateBar();
    if (cmd) {
      cmdHistory.push(cmd);
      cmdHistory = cmdHistory.slice(-100);
      chrome.storage.local.set({ [HISTORY_KEY]: cmdHistory });
    }
    histPos = cmdHistory.length;

    const [name, ...args] = splitArgs(cmd);
    try {
      if (!name) { /* 빈 줄 */ }
      else if (/^\d+$/.test(name)) open([name, ...args]);
      else if (name === 'mvn' || name === 'build') { settle(echoEl); await build(); }
      else if (HANDLERS[name]) await HANDLERS[name](args);
      else if (looksLikeUrl(cmd)) cd([cmd]);
      else if (findSearchInput()) search(splitArgs(cmd));
      else grep(splitArgs(cmd));
    } catch (e) {
      line(['r', `${name}: ${e.message}`]);
    }
    if (curItems.length) {
      navItems = curItems;
      sel = -1;
    }
    if (active && name !== 'mvn' && name !== 'build') settle(echoEl);
  }

  // ---------- 링크 선택 (↑↓ + Enter) ----------
  function select(next) {
    if (!navItems.length) return;
    navItems[sel]?.a.classList.remove('sel');
    sel = next < 0 ? navItems.length - 1 : next % navItems.length;
    const { a } = navItems[sel];
    a.classList.add('sel');
    a.scrollIntoView({ block: 'nearest' });
  }

  function openSelected() {
    const item = navItems[sel];
    if (!item || !item.a.isConnected) return false;
    line(promptNode(), ['m', `xdg-open "${item.entry.text}"`]);
    try {
      openEntry(item.entry, false);
    } catch (err) {
      line(['r', err.message]);
    }
    return true;
  }

  function historyStep(dir) {
    if (histPrefix === null) histPrefix = input.value;
    let i = histPos + dir;
    while (i >= 0 && i < cmdHistory.length && !cmdHistory[i].startsWith(histPrefix)) i += dir;
    if (i < 0) return;
    if (i >= cmdHistory.length) {
      histPos = cmdHistory.length;
      input.value = histPrefix;
      return;
    }
    histPos = i;
    input.value = cmdHistory[i];
  }

  // ---------- tmux 상태바 (클릭으로 실행) ----------
  const BAR_ITEMS = [['ls', '목록'], ['cat', '본문'], ['back', '뒤로'], ['reload', '새로고침'], ['help', '도움말']];

  function updateBar() {
    if (!bar) return;
    bar.replaceChildren(u.el('span', '', '[web]'));
    BAR_ITEMS.forEach(([cmd], i) => {
      const item = u.el('span', cmd === lastCmd ? 'on' : '', `${i}:${cmd}${cmd === lastCmd ? '*' : ''}`);
      item.addEventListener('click', () => {
        if (busy) return;
        run(cmd);
        input.focus({ preventScroll: true });
      });
      bar.appendChild(item);
    });
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    bar.appendChild(u.el('span', 'right', `"dev-server" ${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}-${d.toLocaleString('en', { month: 'short' })}-${String(d.getFullYear()).slice(2)}`));
  }

  // ---------- 자동 실행 ----------
  function autoRun() {
    if (!active || busy) return;
    const cmd = u.findArticle() ? 'cat' : 'ls';
    run(cmd);
    input.focus({ preventScroll: true });
  }

  // 페이지가 다 그려질 때까지(변경이 0.7초 멈출 때까지, 최대 3초) 기다렸다가 실행
  function armAuto() {
    if (!pendingSince) pendingSince = Date.now();
    clearTimeout(idleTimer);
    const wait = Math.max(0, Math.min(700, 3000 - (Date.now() - pendingSince)));
    idleTimer = setTimeout(() => {
      pendingSince = 0;
      autoRun();
    }, wait);
  }

  function onMutation() {
    if (!active) return;
    if (location.href !== lastHref) {
      lastHref = location.href;
      line();
      armAuto();
    } else if (pendingSince) {
      armAuto();
    }
  }

  // ---------- 키 입력 ----------
  function onKeyDown(e) {
    e.stopPropagation(); // 사이트 단축키(/, j, k 등) 차단
    if (e.key === 'Enter') {
      e.preventDefault();
      if (busy) return;
      if (!input.value.trim() && sel >= 0 && openSelected()) return;
      const v = input.value;
      input.value = '';
      run(v);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      // 빈 입력이면 링크 선택, 글자가 있으면 그 글자로 시작하는 명령 기록 검색
      if (!input.value && histPrefix === null) select(sel === -1 && dir < 0 ? -1 : sel + dir);
      else historyStep(dir);
    } else if (e.key === 'Backspace' && !input.value && !busy) {
      e.preventDefault();
      run('back');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const v = input.value.trim();
      const hits = COMMANDS.filter((c) => c.startsWith(v));
      if (v && !v.includes(' ') && hits.length === 1) input.value = hits[0] + ' ';
      else if (v && hits.length > 1) line(promptNode(), v, '\n', hits.join('  '));
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (busy) return;
      out.replaceChildren();
      run('mvn clean install -DskipTests');
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      scroller.scrollBy(0, (e.key === 'PageUp' ? -1 : 1) * scroller.clientHeight * 0.9);
    } else if (e.ctrlKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      out.replaceChildren();
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      // 선택한 글자가 없을 때만 ^C, 있으면 브라우저 복사 그대로
      const sel = String(shadow.getSelection ? shadow.getSelection() : getSelection());
      if (input.selectionStart === input.selectionEnd && !sel) {
        line(promptNode(), input.value + '^C');
        input.value = '';
      }
    }
  }

  // 사이트가 자기 검색창에 포커스를 뺏어가도 타이핑은 셸로 오게 함
  function onWindowKeyDown(e) {
    if (!active || e.composedPath()[0] === input) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    input.focus({ preventScroll: true });
    e.stopPropagation();
  }

  function stopBubble(e) {
    e.stopPropagation();
  }

  // ---------- 시작·종료 ----------
  function start(shadowRoot, util) {
    shadow = shadowRoot;
    u = util;
    active = true;
    links = [];

    const style = u.el('style');
    style.textContent = CSS;
    scroller = u.el('div', 'v');
    out = u.el('div');
    const pl = promptLine = u.el('div', 'pl');
    input = u.el('input');
    input.spellcheck = false;
    input.autocomplete = 'off';
    pl.append(promptNode(), input);
    scroller.append(out, pl);
    bar = u.el('div', 'bar');
    shadow.replaceChildren(style, scroller, bar);
    updateBar();

    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('input', () => { histPrefix = null; });
    input.addEventListener('keyup', stopBubble);
    input.addEventListener('keypress', stopBubble);
    scroller.addEventListener('mouseup', () => {
      const sel = shadow.getSelection ? shadow.getSelection() : getSelection();
      if (!String(sel)) input.focus({ preventScroll: true });
    });
    window.addEventListener('keydown', onWindowKeyDown, true);

    const now = new Date();
    line(`Last login: ${now.toDateString().replace(/ (\d{4})$/, ` ${now.toTimeString().slice(0, 8)} $1`)} from 10.0.2.15`);
    line(['m', '↑↓ 선택 · Enter 열기 · Backspace 뒤로 · 아무 단어나 입력하면 검색 · Esc 숨기기']);
    input.focus({ preventScroll: true });

    chrome.storage.local.get({ [HISTORY_KEY]: [] }, (saved) => {
      cmdHistory = saved[HISTORY_KEY];
      histPos = cmdHistory.length;
    });

    lastHref = location.href;
    armAuto();
  }

  function stop() {
    active = false;
    clearTimeout(idleTimer);
    pendingSince = 0;
    window.removeEventListener('keydown', onWindowKeyDown, true);
    shadow?.replaceChildren();
    shadow = null;
    scroller = null;
    out = null;
    input = null;
    promptLine = null;
    bar = null;
    navItems = [];
    curItems = [];
    sel = -1;
  }

  return { start, stop, onMutation };
})();
