/* global Terminal, FitAddon, Unicode11Addon, WebLinksAddon, WebglAddon, orch */
'use strict';

const $ = (s) => document.querySelector(s);
const tr = I18N.t;            // UI text: English source, Czech in src/i18n.js
const sessions = new Map();   // id -> session data from main
const terms = new Map();      // id -> { term, fit, el, webgl, lastTitle }
let activeId = null;
let fontSize = Number(localStorage.getItem('fontSize')) || 14;

const IS_MAC = orch.platform === 'darwin', IS_WIN = orch.platform === 'win32';
document.documentElement.classList.add('plat-' + orch.platform);
// app shortcuts use Cmd on macOS (Ctrl stays for the terminal: Ctrl+C = interrupt) and Ctrl elsewhere
const modKey = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey);
if (!IS_WIN) {               // before the first applyStatic(): the label is a source string
  const l = document.querySelector('input[name=kind][value=shell]'); if (l) l.nextSibling.textContent = 'Terminal';
}
if (IS_MAC) for (const k of document.querySelectorAll('kbd')) k.textContent = k.textContent.replace('Ctrl+Shift+', '⇧⌘').replace(/^Ctrl\+(?!Tab)/, '⌘');
const isShell = (s) => s.kind === 'shell' || s.kind === 'sshshell';
const isRemote = (s) => s.kind === 'ssh' || s.kind === 'sshshell';

const STATUS = {
  waiting: 'waiting for you',
  running: 'working',
  done: 'done',
  idle: 'ready',
  stopped: 'not running',
};

// warm dark palette (claude.ai dark); ANSI colors shifted to warm tones
const THEME = {
  background: '#262624', foreground: '#f0eee6', cursor: '#d97757', cursorAccent: '#262624',
  selectionBackground: '#d9775755', selectionInactiveBackground: '#d9775733',
  scrollbarSliderBackground: '#8f8c8480', scrollbarSliderHoverBackground: '#b0ada4b0', scrollbarSliderActiveBackground: '#d97757d0',
  black: '#3a3936', red: '#e5735f', green: '#8fb573', yellow: '#e0a458', blue: '#7fa7d9', magenta: '#c49bd6', cyan: '#76b8b0', white: '#c2c0b6',
  brightBlack: '#6b6862', brightRed: '#f08a75', brightGreen: '#a8c98f', brightYellow: '#ecc28c', brightBlue: '#9dbde6', brightMagenta: '#d6b4e3', brightCyan: '#94cbc4', brightWhite: '#faf9f5',
};

// ------------------------------------------------------------------ terminals
function getTerm(id) {
  let t = terms.get(id);
  if (t) return t;
  const el = document.createElement('div');
  el.className = 'term';
  $('#terms').appendChild(el);
  const term = new Terminal({
    fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, Menlo, 'SF Mono', 'DejaVu Sans Mono', 'Ubuntu Mono', 'Segoe UI Symbol', monospace",
    fontSize, lineHeight: 1.2, cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2, scrollback: 20000, allowProposedApi: true,
    theme: THEME, macOptionIsMeta: true, rightClickSelectsWord: false,
    // OSC 8 hyperlinks (Claude Code sends source links this way) => default browser
    linkHandler: { activate: (e, uri) => orch.openExternal(uri), allowNonHttpProtocols: true },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon.WebLinksAddon((e, uri) => orch.openExternal(uri)));
  const inner = document.createElement('div'); inner.className = 'term-inner'; el.appendChild(inner);
  term.open(inner);   // fit addon measures the parent => parent without padding
  t = { term, fit, el, webgl: null, lastTitle: '' };
  terms.set(id, t);

  term.onData((d) => {
    const s = sessions.get(id);
    if (s && !s.running) {
      if (d === '\r') orch.start(id);
      return;
    }
    userWrite(id, d);
  });
  term.onTitleChange((title) => {
    const clean = String(title || '').replace(/^[^\p{L}\p{N}]+/u, '');
    if (clean && clean !== t.lastTitle) { t.lastTitle = clean; orch.setTitle(id, title); }
  });
  term.attachCustomKeyEventHandler((e) => handleKey(e, id, term));
  term.parser.registerOscHandler(52, (data) => osc52(id, data));
  term.onRender(() => preview.rendered(id));   // preview follows terminal scrolling

  // Paste: text is left to xterm (bracketed paste); image => PNG file => its path is pasted,
  // copied files (Explorer) => their paths are pasted. Capture phase = before xterm.
  el.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...cd.files];
    const text = cd.getData('text/plain');
    const realPaths = files.map((f) => orch.pathForFile(f)).filter(Boolean);
    if (realPaths.length) {
      e.preventDefault(); e.stopImmediatePropagation();
      pastePaths(id, term, realPaths);
      return;
    }
    if (text) return; // plain text => xterm
    const img = files.find((f) => f.type.startsWith('image/'))
      || [...cd.items].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).find(Boolean);
    if (!img) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const ssh = isRemote(sessions.get(id) || {});
    if (ssh) flash(id, tr('Uploading image to the remote machine…'));
    img.arrayBuffer().then((buf) => orch.saveImage(new Uint8Array(buf), img.type, id))
      .then((p) => { if (p) term.paste(p + ' '); else flash(id, tr('Image upload failed')); });
  }, true);

  // right click: copies with a selection, pastes without one (like Windows Terminal)
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (term.hasSelection()) { copyText(term.getSelection()); term.clearSelection(); }
    else { term.focus(); orch.nativePaste(); }
  });
  // drag & drop of files => paths
  el.addEventListener('dragover', (e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); el.classList.add('dragover'); });
  el.addEventListener('dragleave', () => el.classList.remove('dragover'));
  el.addEventListener('drop', (e) => {
    e.preventDefault(); el.classList.remove('dragover');
    const paths = [...e.dataTransfer.files].map((f) => orch.pathForFile(f)).filter(Boolean);
    if (paths.length) { pastePaths(id, term, paths); term.focus(); }
  });
  return t;
}

async function pastePaths(id, term, paths) {
  if (isRemote(sessions.get(id) || {})) flash(id, tr('Uploading {n} file(s) to the remote machine…', { n: paths.length }));
  const out = await orch.prepareFiles(id, paths);
  if (out.length) term.paste(out.join(' ') + ' '); else flash(id, tr('File upload failed'));
}

// short message in the bottom-right corner of the terminal
function flash(id, text) {
  const t = terms.get(id); if (!t) return;
  let f = t.el.querySelector('.flash');
  if (!f) { f = document.createElement('div'); f.className = 'flash'; t.el.appendChild(f); }
  f.textContent = text; f.classList.add('show');
  clearTimeout(f._t); f._t = setTimeout(() => f.classList.remove('show'), 2500);
}

async function copyText(text) {
  if (!text) return;
  let ok = true;
  try { await navigator.clipboard.writeText(text); }
  catch { try { await orch.copy(text); } catch { ok = false; } }
  if (activeId) flash(activeId, ok ? tr('Copied') : tr('Copy failed'));
}

// OSC 52: a program in the terminal (e.g. Claude in fullscreen mode, also over SSH) writes to the clipboard.
// Write only, and only from the currently open session; reading the clipboard ("?") is intentionally unsupported.
function osc52(id, data) {
  const b64 = data.slice(data.indexOf(';') + 1);
  if (id === activeId && b64 && b64 !== '?' && b64.length < 4e6) {
    try { copyText(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))); } catch { /* invalid base64 */ }
  }
  return true;
}

function handleKey(e, id, term) {
  if (e.type !== 'keydown') return true;
  const k = e.key.toLowerCase();
  // global app shortcuts
  if (appShortcut(e)) return false;
  // Ctrl+V / Ctrl+Shift+V (Cmd+V on macOS) – xterm ignores the key, the browser fires 'paste' (handled above)
  if (modKey(e) && !e.altKey && k === 'v') return false;
  // macOS: Cmd+C copies the selection, Ctrl+C always goes to the process; other Cmd keys are not sent to the terminal
  if (IS_MAC && e.metaKey) {
    if (k === 'c') { e.preventDefault(); if (term.hasSelection()) { copyText(term.getSelection()); term.clearSelection(); } }
    return false;
  }
  // Ctrl+C with a selection = copy, otherwise a normal ^C to the process; Ctrl+Shift+C always copies
  if (!IS_MAC && e.ctrlKey && !e.altKey && k === 'c' && (term.hasSelection() || e.shiftKey)) {
    e.preventDefault();
    if (term.hasSelection()) { copyText(term.getSelection()); term.clearSelection(); }
    return false;
  }
  // Shift+Enter = new line in the Claude prompt (ESC CR like Alt+Enter)
  if (e.shiftKey && !e.ctrlKey && !e.altKey && k === 'enter') { e.preventDefault(); userWrite(id, '\x1b\r'); return false; }
  return true;
}

function appShortcut(e) {
  const k = e.key.toLowerCase();
  if (modKey(e) && e.shiftKey && k === 't') { e.preventDefault(); openModal(); return true; }
  if (modKey(e) && e.shiftKey && k === 'h') { e.preventDefault(); openHistory(); return true; }
  if (modKey(e) && e.shiftKey && k === 'm') { e.preventDefault(); preview.toggle(); renderTopbar(); return true; }
  if (e.ctrlKey && k === 'tab') { e.preventDefault(); cycle(e.shiftKey ? -1 : 1); return true; }
  if (modKey(e) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key) && e.code.startsWith('Digit')) {
    const list = ordered(); const s = list[Number(e.key) - 1];
    if (s) { e.preventDefault(); activate(s.id); return true; }
  }
  if (k === 'f2' && activeId) { e.preventDefault(); startRename(activeId); return true; }
  if (modKey(e) && (k === '=' || k === '+')) { e.preventDefault(); setFont(fontSize + 1); return true; }
  if (modKey(e) && k === '-') { e.preventDefault(); setFont(fontSize - 1); return true; }
  if (modKey(e) && k === '0') { e.preventDefault(); setFont(14); return true; }
  return false;
}

function setFont(n) {
  fontSize = Math.max(9, Math.min(28, n));
  localStorage.setItem('fontSize', String(fontSize));
  for (const t of terms.values()) t.term.options.fontSize = fontSize;
  fitActive();
}

function fitActive() {
  const t = activeId && terms.get(activeId);
  if (!t || !t.el.classList.contains('visible')) return;
  try {
    t.fit.fit();
    orch.resize(activeId, t.term.cols, t.term.rows);
  } catch { /* hidden */ }
}

function enableWebgl(t) {
  if (t.webgl) return;
  try {
    const w = new WebglAddon.WebglAddon();
    w.onContextLoss(() => { w.dispose(); t.webgl = null; });
    t.term.loadAddon(w);
    t.webgl = w;
  } catch { t.webgl = null; }
}
function disableWebgl(t) {
  if (t.webgl) { try { t.webgl.dispose(); } catch { } t.webgl = null; }
}

let autoTimer = null;
// switching to a non-running session resumes it right away (short delay: Ctrl+Tab must not start everything it merely passes over)
function autoStart(id, wasActive) {
  clearTimeout(autoTimer);
  if (!orch.autoStart || wasActive || sessions.get(id).running) return;
  autoTimer = setTimeout(() => {
    const s = sessions.get(id);
    if (activeId !== id || !s || s.running) return;
    const t = terms.get(id); if (t) t.term.reset();      // drop the message and old output, Claude redraws the history
    orch.start(id);
  }, 350);
}

function activate(id, { auto = true } = {}) {
  if (!sessions.has(id)) return;
  const wasActive = activeId === id;
  sidebar.reveal(id);
  const prev = activeId && terms.get(activeId);
  activeId = id;
  localStorage.setItem('active', id);
  const t = getTerm(id);
  for (const [tid, x] of terms) x.el.classList.toggle('visible', tid === id);
  if (prev && prev !== t) disableWebgl(prev);   // WebGL only for the visible terminal (context limit)
  enableWebgl(t);
  $('#empty').style.display = 'none';
  requestAnimationFrame(() => { fitActive(); if (!renaming) t.term.focus(); });   // renaming must not lose focus
  orch.setActive(id);
  renderList();
  preview.show(id);
  if (auto) autoStart(id, wasActive); else clearTimeout(autoTimer);
}

function cycle(dir) {
  const list = ordered();
  if (!list.length) return;
  if (!list.some((s) => s.id === activeId)) { activate(list[0].id); return; }
  const i = list.findIndex((s) => s.id === activeId);
  activate(list[(i + dir + list.length) % list.length].id);
}

// ------------------------------------------------------------------ sidebar
function ordered() { return sidebar.visible(); }   // sidebar order without collapsed folders (Ctrl+Tab, Ctrl+1…9)

function ago(ts) {
  const d = Math.max(0, (Date.now() - ts) / 1000);
  if (d < 60) return tr('now');
  if (d < 3600) return `${Math.floor(d / 60)} min`;
  if (d < 86400) return `${Math.floor(d / 3600)} h`;
  return `${Math.floor(d / 86400)} d`;
}

function statusOf(s) {
  if (!s.running) return 'stopped';
  if (isShell(s)) return 'idle';
  return s.status || 'idle';
}

const EXT_LABEL = { codex: 'Codex', antigravity: 'Antigravity', claude: 'Claude', peer: '↔ chat' };   // foreign agents (subagents)
const KIND_LABEL = { codex: 'Codex', agy: 'Antigravity' };   // session main agent other than Claude
const agentCount = (n) => I18N.agents(n);
let renaming = false;          // a redraw would wipe the name being typed
// while a mouse button is held, don't redraw: the element would vanish between press and release and the click would be lost
let pressed = false, renderPending = false;
window.addEventListener('mousedown', () => { pressed = true; }, true);
function released() { pressed = false; if (renderPending) setTimeout(() => { if (renderPending) renderList(); }, 0); }
for (const ev of ['mouseup', 'dragend']) window.addEventListener(ev, released, true);
window.addEventListener('blur', (e) => { if (e.target === window) released(); });   // only the window, not an element losing focus

function renderList() {
  if (renaming || sidebar.dragging()) return;
  if (pressed) { renderPending = true; return; }
  renderPending = false;
  const list = $('#list');
  const items = [...sessions.values()];
  const counts = { waiting: 0, running: 0, done: 0 };
  const keepTop = list.scrollTop;
  list.textContent = '';
  const itemEl = (s) => {
    const st = statusOf(s);
    const el = document.createElement('div');
    el.className = `item s-${st}` + (s.id === activeId ? ' active' : '') + (s.attention ? ' attention' : '');
    el.dataset.id = s.id;

    const dot = document.createElement('div'); dot.className = 'dot';
    const body = document.createElement('div'); body.className = 'body';
    const row1 = document.createElement('div'); row1.className = 'row1';
    const name = document.createElement('span'); name.className = 'name'; name.textContent = s.name;
    row1.appendChild(name);
    if (s.kind !== 'claude') { const k = document.createElement('span'); k.className = 'kind-shell' + (isRemote(s) ? ' ssh' : '') + (KIND_LABEL[s.kind] ? ' k-' + s.kind : ''); k.textContent = { ssh: 'SSH', sshshell: 'SSH >_', shell: IS_WIN ? 'CMD' : '>_', codex: 'Codex', agy: 'AGY' }[s.kind]; row1.appendChild(k); }
    const badge = document.createElement('span'); badge.className = 'badge';
    badge.textContent = tr(isShell(s) && s.running ? 'running' : STATUS[st]) + ' · ' + ago(s.updatedAt || s.createdAt);
    row1.appendChild(badge);
    const folder = document.createElement('div'); folder.className = 'folder'; folder.title = s.cwd;
    const ltr = document.createElement('span'); ltr.textContent = where(s); folder.appendChild(ltr);   // truncated from the left (rtl), the text itself stays ltr
    if (s.worktree) {                                     // own worktree: branch badge + the folder the user picked
      folder.className = 'folder wtline'; folder.title = tr('Git worktree') + ': ' + s.cwd; folder.textContent = '';
      const w = document.createElement('span'); w.className = 'wt';
      const wn = document.createElement('span'); wn.textContent = (s.stats && s.stats.branch) || s.worktree.branch; w.appendChild(wn);
      const pth = document.createElement('span'); pth.className = 'wtpath';
      const pin = document.createElement('span'); pin.textContent = s.worktree.base; pth.appendChild(pin);
      folder.append(w, pth);
    }
    const sub = document.createElement('div'); sub.className = 'sub';
    const title = /^[a-z]:\\.*\.exe$/i.test(s.title || '') ? '' : s.title;  // a title like "C:\…\ssh.exe" says nothing
    sub.textContent = (st === 'waiting' && s.message) ? s.message : (title || s.lastPrompt || (s.running ? '' : tr('Enter in terminal = resume')));
    sub.title = s.lastPrompt || '';
    body.append(row1, folder, sub);
    const agents = s.running ? (s.agents || []) : [];
    if (agents.length && s.id === activeId) {              // open session: agents as subtasks
      const box = document.createElement('div'); box.className = 'agents';
      for (const a of agents) {
        const r = document.createElement('div'); r.className = 'agent' + (EXT_LABEL[a.type] ? ' ext ' + a.type : '') + (preview.agent() === a.id ? ' sel' : ''); r.dataset.agent = a.id;
        r.addEventListener('click', (e) => { e.stopPropagation(); preview.showAgent(s.id, a.id); });
        r.addEventListener('dblclick', (e) => e.stopPropagation()); r.title = `${a.type}${a.desc ? ': ' + a.desc : ''}`;
        const d = document.createElement('span'); d.className = 'a-dot';
        const n = document.createElement('span'); n.className = 'a-name'; n.textContent = a.desc || a.type;
        const t = document.createElement('span'); t.className = 'a-info'; t.textContent = [a.tool && tr(a.tool), ago(a.started)].filter(Boolean).join(' · ');
        if (EXT_LABEL[a.type]) { const k = document.createElement('span'); k.className = 'a-kind'; k.textContent = tr(EXT_LABEL[a.type]); r.append(d, k, n, t); } else r.append(d, n, t);
        box.appendChild(r);
      }
      body.appendChild(box);
    } else if (agents.length) {                            // others: count only
      const n = document.createElement('div'); n.className = 'agents-count'; n.textContent = '↳ ' + agentCount(agents.length);
      body.appendChild(n);
    }

    const actions = document.createElement('div'); actions.className = 'actions';
    const btn = (label, title, fn) => {
      const b = document.createElement('button'); b.textContent = label; b.title = title;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      actions.appendChild(b);
    };
    if (s.running) btn('■', tr('Stop process'), () => orch.kill(s.id));
    else {
      btn('▶', tr(isShell(s) ? 'Start' : 'Resume conversation'), () => { orch.start(s.id); activate(s.id); });
      if (s.kind === 'claude' || KIND_LABEL[s.kind]) btn('↻', tr('Start a new conversation in the same folder'), () => { orch.start(s.id, { fresh: true }); activate(s.id); });
      btn('✕', tr('Remove from list'), () => removeSession(s.id));
    }
    if (!isRemote(s)) btn('📁', tr('Open folder'), () => orch.openFolder(s.cwd));

    el.append(dot, body, actions);
    el.addEventListener('click', () => activate(s.id));
    sidebar.makeDraggable(el, { type: 'session', id: s.id });
    return el;
  };
  sidebar.draw(list, itemEl);
  list.scrollTop = keepTop;
  for (const s of items) { const st = statusOf(s); if (st in counts) counts[st]++; }
  const c = $('#counts'); c.textContent = '';
  const add = (cls, txt) => { const sp = document.createElement('span'); sp.className = cls; sp.textContent = txt; c.appendChild(sp); };
  add('total', `${items.length} ${items.length === 1 ? 'session' : 'sessions'}`);
  if (counts.waiting) add('waiting', tr('{n} waiting for you', { n: counts.waiting }));
  if (counts.running) add('running', tr('{n} working', { n: counts.running }));
  if (counts.done) add('done', tr('{n} done', { n: counts.done }));
  $('#empty').style.display = items.length && activeId ? 'none' : 'flex';
  document.title = counts.waiting ? `(${counts.waiting}) Orch` : 'Orch';
  renderTopbar();
}

function where(s) { return isRemote(s) ? `${s.host}:${s.cwd}` : s.cwd; }

function renderTopbar() {
  const bar = $('#topbar'); bar.textContent = '';
  const s = activeId && sessions.get(activeId);
  if (!s) return;
  const st = statusOf(s);
  const name = document.createElement('span'); name.className = 't-name'; name.textContent = s.name;
  const status = document.createElement('span'); status.className = `t-status ${st}`;
  status.textContent = tr(isShell(s) && s.running ? 'running' : STATUS[st]);
  const folder = document.createElement('span'); folder.className = 't-folder'; folder.textContent = where(s);
  bar.append(name, status, folder);

  // data from the Claude statusline: model · branch | context | cost
  const st2 = s.stats || {};
  const stats = document.createElement('div'); stats.className = 't-stats';
  const pill = (cls, text, title) => {
    const el = document.createElement('span'); el.className = 'pill ' + cls; el.textContent = text;
    if (title) el.title = title;
    stats.appendChild(el); return el;
  };
  if (st2.model || (KIND_LABEL[s.kind] && s.running)) {       // Codex / Antigravity: selectable even when the model is not known yet
    const canSwitch = s.kind === 'claude' || s.kind === 'ssh' || !!KIND_LABEL[s.kind];
    const el = pill('model', (st2.model || tr('Model')) + (st2.effort ? ' ' + st2.effort : '') + (s.running && canSwitch ? ' ▾' : ''), tr(!canSwitch ? 'Model' : s.running ? 'Change model' : 'Model (session not running)'));
    if (s.running && canSwitch) {
      el.classList.add('clickable');
      el.addEventListener('click', (e) => { e.stopPropagation(); openModelMenu(el, s); });
    }
  }
  if (st2.branch) {                                       // click = Git panel (commit, push, pull request)
    const el = pill('branch clickable', st2.branch, tr('Git branch – click to commit, push or open a pull request'));
    el.addEventListener('click', () => openGit(s.id));
  }
  if (st2.ctx !== null && st2.ctx !== undefined) {
    const el = pill('ctx', '', tr('Context window usage: {pct} %', { pct: Math.round(st2.ctx) }));
    el.append(meter(st2.ctx), document.createTextNode(`ctx ${Math.round(st2.ctx)}%`));
  }
  if (st2.cost !== null && st2.cost !== undefined) pill('cost', '$' + st2.cost.toFixed(2), tr('Cost of this session (API equivalent)'));
  if (!isShell(s)) {
    const el = pill('pv-btn' + (preview.isOpen() ? ' on' : ''), tr('Preview'), tr('Replies with markdown and math (Ctrl+Shift+M)').replace('Ctrl+Shift+', IS_MAC ? '⇧⌘' : 'Ctrl+Shift+'));
    el.classList.add('clickable');
    el.addEventListener('click', () => { preview.toggle(); renderTopbar(); });
  }
  bar.appendChild(stats);
  renderLimits();
}

function meter(pct) {
  const m = document.createElement('span'); m.className = 'meter' + (pct >= 80 ? ' hot' : pct >= 50 ? ' warm' : '');
  const f = document.createElement('i'); f.style.width = Math.max(2, Math.min(100, pct)) + '%';
  m.appendChild(f); return m;
}

function fmtReset(ts) {
  if (!ts) return '';
  const d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts);
  if (isNaN(d)) return '';
  const diff = d - Date.now();
  if (diff <= 0) return '';
  const h = Math.floor(diff / 3600e3), m = Math.floor((diff % 3600e3) / 60e3);
  return h >= 24 ? tr('resets in {d} d {h} h', { d: Math.floor(h / 24), h: h % 24 }) : tr('resets in {h} h {m} min', { h, m });
}

let limits = null;
// account limits: one thin line at bottom left, only for the open session's agent (Claude / Codex / Antigravity)
const limitOwner = (key) => (key.startsWith('codex_') ? 'codex' : key.startsWith('agy_') ? 'agy' : 'claude');
function renderLimits() {
  const box = $('#limits'); box.textContent = '';
  const s = activeId && sessions.get(activeId);
  const owner = !s ? 'claude' : s.kind === 'codex' || s.kind === 'agy' ? s.kind : isShell(s) ? null : 'claude';
  const items = owner && limits ? (limits.items || []).filter((it) => limitOwner(it.key) === owner && it.pct !== null && it.pct !== undefined) : [];
  if (!items.length) { box.hidden = true; return; }
  box.hidden = false;
  const el = box;
  const who = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' }[owner];
  const lines = [];
  // Antigravity has separate limits for Gemini and for Claude/GPT models: show those of the current model, all of them in the tooltip
  const third = /^(claude|gpt)/i.test(s?.stats?.model || '');
  for (const it of items) {
    const label = owner === 'claude' ? limitLabel(it.key) : String(it.label || it.key).replace(/^(Codex|Antigravity)\s+/, '');
    const g = document.createElement('span'); g.className = 'lim';
    const l = document.createElement('span'); l.className = 'lim-label'; l.textContent = label;
    g.append(l, meter(it.pct), document.createTextNode(Math.round(it.pct) + '%'));
    if (owner !== 'agy' || it.key.startsWith('agy_3p') === third) el.appendChild(g);
    lines.push(`${label}: ${Math.round(it.pct)} %${fmtReset(it.reset) ? ' (' + fmtReset(it.reset) + ')' : ''}`);
  }
  el.title = [tr('{who} account limits', { who }), ...lines].join('\n');
}

function limitLabel(key) {
  if (key === 'five_hour') return '5 h';
  if (key === 'seven_day') return tr('7 days');
  const m = key.match(/^seven_day_(.+)$/);
  if (m) {
    const known = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable', haiku: 'Haiku', overage_included: 'extra', oauth_apps: 'apps', cowork: 'Cowork' };
    return '7 d · ' + (known[m[1]] || m[1].charAt(0).toUpperCase() + m[1].slice(1));
  }
  return key;
}

// ------------------------------------------------------------------ model switcher
const MODELS = [
  { id: 'claude-fable-5-2', label: 'Fable 5.2', hint: 'most capable' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', hint: '' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', hint: 'faster, cheaper' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', hint: 'fastest' },
  { id: 'default', label: 'Default', hint: 'from settings' },
];

function openModelMenu(anchor, s) {
  closeModelMenu();
  if (KIND_LABEL[s.kind]) return openTuiModelMenu(anchor, s);
  const menu = document.createElement('div'); menu.id = 'model-menu';
  const cur = (s.stats && s.stats.model || '').toLowerCase();
  for (const m of MODELS) {
    const it = document.createElement('div'); it.className = 'mm-item' + (cur && cur === m.label.toLowerCase() ? ' cur' : '');
    const l = document.createElement('span'); l.textContent = tr(m.label);
    const h = document.createElement('span'); h.className = 'mm-hint'; h.textContent = tr(m.hint);
    it.append(l, h);
    it.addEventListener('click', () => { closeModelMenu(); switchModel(s, m.id); });
    menu.appendChild(it);
  }
  const sep = document.createElement('div'); sep.className = 'mm-sep'; menu.appendChild(sep);
  const pick = document.createElement('div'); pick.className = 'mm-item';
  pick.textContent = tr('Model and effort picker in Claude…');
  const kb = document.createElement('kbd'); kb.textContent = 'Alt+P'; pick.appendChild(kb);
  pick.addEventListener('click', () => { closeModelMenu(); orch.write(s.id, '\x1bp'); focusTerm(); });
  menu.appendChild(pick);
  if (s.status === 'running') {
    const w = document.createElement('div'); w.className = 'mm-warn'; w.textContent = tr('Claude is working – the change applies to the next message.');
    menu.appendChild(w);
  }
  showModelMenu(menu, anchor.getBoundingClientRect());
}
function showModelMenu(menu, r) {
  if (!menu.isConnected) { document.body.appendChild(menu); setTimeout(() => document.addEventListener('mousedown', outsideClose, true), 0); }
  menu.style.top = (r.bottom + 6) + 'px';
  menu.style.left = Math.min(r.left, window.innerWidth - menu.offsetWidth - 12) + 'px';
}

// Codex / Antigravity: the models and efforts their CLI offers to this account
async function openTuiModelMenu(anchor, s) {
  const menu = document.createElement('div'); menu.id = 'model-menu';
  const r = anchor.getBoundingClientRect();          // the top bar may be re-rendered while the list loads
  const note = (text) => { const w = document.createElement('div'); w.className = 'mm-warn'; w.textContent = text; menu.appendChild(w); };
  note(tr('Loading models…')); showModelMenu(menu, r);
  const list = await orch.models(s.kind).catch(() => []);
  if (!menu.isConnected) return;
  menu.textContent = '';
  s = sessions.get(s.id) || s;
  const st = s.stats || {}, busy = s.status === 'running' || s.status === 'waiting';
  if (!list.length) note(tr('{cli} did not return its models.', { cli: KIND_LABEL[s.kind] }));
  const choose = (m, effort) => { closeModelMenu(); switchTuiModel(s.id, m, m.efforts.find((e) => e.effort === effort)); };
  for (const m of list) {
    const cur = m.id === st.modelId;
    const it = document.createElement('div'); it.className = 'mm-item' + (cur ? ' cur' : '') + (busy ? ' off' : '');
    const l = document.createElement('span'); l.textContent = m.label; it.append(l);
    if (!busy) it.addEventListener('click', () => choose(m, m.efforts.some((e) => e.effort === st.effort) ? st.effort : m.effort));
    menu.appendChild(it);
    if (!cur || m.efforts.length < 2) continue;
    const row = document.createElement('div'); row.className = 'mm-efforts' + (busy ? ' off' : '');
    for (const e of m.efforts) {
      const b = document.createElement('span'); b.className = 'mm-effort' + (e.effort === st.effort ? ' cur' : ''); b.textContent = e.effort;
      if (!busy) b.addEventListener('click', () => choose(m, e.effort));
      row.appendChild(b);
    }
    menu.appendChild(row);
  }
  if (busy) note(tr('The model can be changed once {cli} finishes or gets your answer.', { cli: KIND_LABEL[s.kind] }));
  showModelMenu(menu, r);
}

// What the CLI shows: the text of its prompt box (between the last two rules) and the status line below it
function tuiScreen(id) {
  const t = terms.get(id); if (!t) return { prompt: '', status: '' };
  const b = t.term.buffer.active, lines = [];
  for (let i = b.baseY; i < b.baseY + t.term.rows; i++) lines.push(b.getLine(i)?.translateToString(true) || '');
  const rules = lines.flatMap((x, i) => (/^\s*[─━]{10,}\s*$/.test(x) ? [i] : []));
  const [from, to] = rules.slice(-2);
  return to === undefined ? { prompt: '', status: '' } : { prompt: lines.slice(from + 1, to).join('').replace(/\s+/g, ''), status: lines.slice(to + 1).join(' ') };
}
// Keyboard input. While Orch types a command into the CLI, it waits (answers of the terminal itself pass), so the two cannot mix
const heldInput = new Map();   // id -> [data]
const TERM_REPLY = /^\x1b(\[[?>=]?[\d;]*[Rcnuy]|\[\??[\d;]*\$y|\[[IO]$|[\]P])/;
function userWrite(id, data) {
  if (heldInput.has(id) && !TERM_REPLY.test(data)) heldInput.get(id).push(data); else orch.write(id, data);
}
async function until(fn, ms) { for (const end = Date.now() + ms; Date.now() < end;) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; }
// Types /model into the CLI. Enter is sent only when the prompt holds exactly our command: in a dialog (permission, folder
// trust) it would confirm whatever is selected there, and after an unfinished message it would send that message.
async function switchTuiModel(id, m, e) {
  if (heldInput.has(id)) return;
  heldInput.set(id, []);
  let clean = false;
  try { clean = await typeModelCommand(id, m, e); } finally {
    const held = heldInput.get(id); heldInput.delete(id);
    if (clean) for (const d of held) orch.write(id, d);       // otherwise our text may still be there: a held Enter would send it
  }
}
// true = the prompt is as the user left it
async function typeModelCommand(id, m, e) {
  const s = sessions.get(id); if (!s || !s.running) return true;
  const cli = KIND_LABEL[s.kind];
  const cmd = s.kind === 'codex' ? `/model ${m.id}${e ? ' --reasoning=' + e.effort : ''}` : `/model ${e ? e.id : m.id}`;
  const want = cmd.replace(/\s+/g, ''), typed = () => tuiScreen(id).prompt.slice(1) === want;
  if (s.status === 'running' || s.status === 'waiting' || !/^[›>](?!\d+\.)/.test(tuiScreen(id).prompt)) { flash(id, tr('{cli} is not at its prompt – the model was not changed', { cli })); return true; }
  focusTerm();
  const before = tuiScreen(id).prompt;                // a draft or the CLI's placeholder
  const inDraft = () => { const p = tuiScreen(id).prompt; return p.length === before.length + want.length && p.replace(want, '') === before; };
  orch.writeCommand(id, cmd);
  await until(() => typed() || inDraft(), 3000);
  if (!typed()) {
    // take back only what is provably ours: the draft with our command inserted at the cursor
    const undo = inDraft();
    if (undo) orch.writeCommand(id, '\x7f'.repeat(cmd.length));
    flash(id, tr('Clear the prompt in {cli} first – the model was not changed', { cli }));
    return undo && until(() => tuiScreen(id).prompt === before, 3000);
  }
  await new Promise((r) => setTimeout(r, 200));       // Enter right after the text would count as a paste
  if (!typed()) return false;
  orch.writeCommand(id, '\r');
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const shown = new RegExp(esc(m.label) + (e ? '[\\s·]+' + esc(e.effort) + '(?![\\w-])' : ''), 'i');
  if (await until(() => !typed() && shown.test(tuiScreen(id).status), 6000)) { orch.modelPicked(id, { modelId: m.id, model: m.label, effort: e ? e.effort : '' }); return true; }
  flash(id, tr('{cli} did not confirm the model change – see the terminal', { cli }));
  return false;
}
function outsideClose(e) { if (!e.target.closest('#model-menu')) closeModelMenu(); }
function closeModelMenu() {
  const m = document.getElementById('model-menu'); if (m) m.remove();
  document.removeEventListener('mousedown', outsideClose, true);
}
function focusTerm() { const t = terms.get(activeId); if (t) t.term.focus(); }

function switchModel(s, modelId) {
  if (!s.running) return;
  // Ctrl+L clears pending input, then /model <id>; Enter separately (otherwise Claude would take it as pasted text)
  orch.write(s.id, '\x0c');
  setTimeout(() => orch.write(s.id, `/model ${modelId}`), 60);
  setTimeout(() => orch.write(s.id, '\r'), 260);
  focusTerm();
}

function removeSession(id) {
  orch.remove(id);
}

function startRename(id) {
  const s = sessions.get(id);
  if (s) renameInline(document.querySelector(`.item[data-id="${id}"] .name`), s.name, (v) => orch.rename(id, v));
}
function renameInline(el, value, save) {
  if (!el || renaming) return;
  renaming = true;
  const input = document.createElement('input');
  input.value = value;
  el.textContent = '';
  el.appendChild(input);
  input.focus(); input.select();
  let done = false;
  const finish = (ok) => {
    if (done) return; done = true; renaming = false;
    if (ok && input.value.trim()) save(input.value.trim());
    renderList();
    const t = terms.get(activeId); if (t) t.term.focus();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

// ------------------------------------------------------------------ modal "New session"
let folderList = [];
let filtered = [];
let sel = 0;

let localFolders = [];
let remoteCache = {};          // host -> dirs
async function openModal() {
  localFolders = await orch.folders();
  const hosts = await orch.sshHosts();
  const dl = $('#f-hosts'); dl.textContent = '';
  for (const h of hosts) { const o = document.createElement('option'); o.value = h; dl.appendChild(o); }
  if (!$('#f-host').value && hosts[0]) $('#f-host').value = hosts[0];
  $('#f-filter').value = '';
  $('#f-name').value = '';
  $('#f-wt').checked = false; $('#f-branch').value = ''; $('#f-branch').disabled = true; $('#f-error').hidden = true;
  const cfg = await orch.config().catch(() => null);
  (document.querySelector(`input[name=kind][value=${cfg?.main || 'claude'}]`) || document.querySelector('input[name=kind][value=claude]')).checked = true;
  onKindChange();
  $('#modal').hidden = false;
  $('#f-filter').focus();
}
function currentKind() { return document.querySelector('input[name=kind]:checked').value; }
async function onKindChange() {
  const ssh = isRemote({ kind: currentKind() });
  $('#f-sshrow').hidden = !ssh;
  $('#f-browse').hidden = ssh;
  $('#f-wtrow').hidden = ssh;                     // worktrees only for local folders
  $('#f-filter').placeholder = tr(ssh ? 'Remote folder – type to filter, or enter a path (~/project)' : 'Folder – type to filter, or paste a full path');
  if (!ssh) { folderList = localFolders; filterFolders(); return; }
  await loadRemoteDirs();
}
// recent folders of the selected server + folders loaded from the server
function remoteFolders(host) {
  const recent = [...sessions.values()].filter((s) => isRemote(s) && s.host === host).sort((a, b) => b.createdAt - a.createdAt).map((s) => s.cwd);
  const seen = new Set();
  return [...recent.map((path) => ({ path, recent: true })), ...(remoteCache[host] || [])].filter((f) => !seen.has(f.path) && seen.add(f.path));
}
async function loadRemoteDirs(force) {
  const host = $('#f-host').value.trim();
  folderList = [];
  if (!host) { filterFolders(); return; }
  if (!force && remoteCache[host]) { folderList = remoteFolders(host); filterFolders(); return; }
  const box = $('#f-list'); box.textContent = '';
  const msg = document.createElement('div'); msg.className = 'opt muted'; msg.textContent = tr('Loading folders from {host}…', { host }); box.appendChild(msg);
  const r = await orch.sshDirs(host);
  if (host !== $('#f-host').value.trim() || !isRemote({ kind: currentKind() })) return;
  if (!r.ok) {
    box.textContent = ''; const d = document.createElement('div'); d.className = 'opt err';
    d.textContent = tr('Connection failed: {err}', { err: r.error || tr('unknown error') }); box.appendChild(d); return;
  }
  remoteCache[host] = r.dirs.map((p) => ({ path: p }));
  folderList = remoteFolders(host);
  filterFolders();
}
function closeModal() {
  $('#modal').hidden = true;
  const t = terms.get(activeId); if (t) t.term.focus();
}
function filterFolders() {
  const q = $('#f-filter').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  filtered = folderList.filter((f) => q.every((p) => f.path.toLowerCase().includes(p)));
  sel = 0;
  drawFolders();
}
function drawFolders() {
  const box = $('#f-list'); box.textContent = '';
  filtered.forEach((f, i) => {
    const o = document.createElement('div');
    o.className = 'opt' + (i === sel ? ' sel' : '');
    o.textContent = f.path;
    if (f.recent) { const tg = document.createElement('span'); tg.className = 'tag'; tg.textContent = tr('recent'); o.appendChild(tg); }
    o.addEventListener('click', () => { sel = i; drawFolders(); });
    o.addEventListener('dblclick', () => { sel = i; createFromModal(); });
    box.appendChild(o);
  });
  const cur = box.children[sel]; if (cur) cur.scrollIntoView({ block: 'nearest' });
}
async function createFromModal() {
  const typed = $('#f-filter').value.trim().replace(/^"|"$/g, '');
  const kind = currentKind();
  const remote = isRemote({ kind });
  const looksLikePath = remote || !IS_WIN ? /^(~|\/)/.test(typed) && !filtered.some((f) => f.path === typed) : /^[a-z]:\\|^\\\\/i.test(typed);
  const cwd = looksLikePath ? typed : (filtered[sel] && filtered[sel].path);
  if (!cwd) return;
  const host = $('#f-host').value.trim();
  if (remote && !host) { $('#f-host').focus(); return; }
  const worktree = !remote && $('#f-wt').checked ? { branch: $('#f-branch').value.trim() } : null;
  if (creating) return;
  creating = true; $('#f-create').disabled = true; $('#f-error').hidden = true;
  try {
    const s = await orch.create({ cwd, name: $('#f-name').value, kind, host, worktree });
    sessions.set(s.id, s);
    $('#modal').hidden = true;
    activate(s.id);
  } catch (err) {
    const msg = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    $('#f-error').textContent = msg; $('#f-error').hidden = false;
    $('#f-filter').style.borderColor = '#f85149';
    setTimeout(() => { $('#f-filter').style.borderColor = ''; }, 1200);
  } finally { creating = false; $('#f-create').disabled = false; }
}
let creating = false;
$('#f-wt').addEventListener('change', () => { $('#f-branch').disabled = !$('#f-wt').checked; if ($('#f-wt').checked) $('#f-branch').focus(); });

$('#f-filter').addEventListener('input', filterFolders);
for (const r of document.querySelectorAll('input[name=kind]')) r.addEventListener('change', onKindChange);
$('#f-host').addEventListener('change', () => loadRemoteDirs());
$('#f-host').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); loadRemoteDirs(true); $('#f-filter').focus(); } });
$('#f-reload').addEventListener('click', () => loadRemoteDirs(true));
$('#modal').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(filtered.length - 1, sel + 1); drawFolders(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); drawFolders(); }
  else if (e.key === 'Enter') { e.preventDefault(); createFromModal(); }
});
$('#modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeModal(); });
$('#f-browse').addEventListener('click', async () => {
  const p = await orch.pickFolder();
  if (p) { $('#f-filter').value = p; filterFolders(); $('#f-name').focus(); }
});
$('#f-cancel').addEventListener('click', closeModal);
$('#f-create').addEventListener('click', createFromModal);
$('#btn-new').addEventListener('click', openModal);
$('#btn-new2').addEventListener('click', openModal);

// shortcuts when focus is not in the terminal
document.addEventListener('keydown', (e) => {
  if (!$('#modal').hidden || e.defaultPrevented) return;   // the terminal already handled the shortcut
  if (e.target && e.target.tagName === 'INPUT') return;
  appShortcut(e);
});

// ------------------------------------------------------------------ splitter
(() => {
  const saved = Number(localStorage.getItem('sidebarW'));
  if (saved) document.documentElement.style.setProperty('--sidebar-w', saved + 'px');
  const sp = $('#splitter');
  let drag = false;
  sp.addEventListener('mousedown', (e) => { drag = true; sp.classList.add('drag'); e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const w = Math.max(200, Math.min(600, e.clientX));
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
    localStorage.setItem('sidebarW', String(w));
  });
  window.addEventListener('mouseup', () => { if (drag) { drag = false; sp.classList.remove('drag'); fitActive(); } });
})();

new ResizeObserver(() => fitActive()).observe($('#terms'));

// ------------------------------------------------------------------ events from main
orch.onData((id, data) => getTerm(id).term.write(data));
orch.onUpdate((s) => {
  const prev = sessions.get(s.id);
  sessions.set(s.id, s);
  if (!prev) getTerm(s.id);
  if (prev && prev.status !== s.status && (s.status === 'done' || s.status === 'waiting')) preview.finished(s.id);
  if (s.id === activeId && s.attention) orch.setActive(s.id);
  renderList();
  if (prev) preview.agentsChanged(s.id);
});
orch.onRemoved((id) => {
  sessions.delete(id);
  const t = terms.get(id);
  if (t) { disableWebgl(t); t.term.dispose(); t.el.remove(); terms.delete(id); }
  if (activeId === id) {
    activeId = null;
    const next = ordered()[0] || [...sessions.values()][0];
    if (next) activate(next.id, { auto: false });        // removing a session must not start the next one
  }
  renderList();
});
orch.onFocus((id) => activate(id));
orch.onLimits((l) => { limits = l; renderLimits(); });
orch.limits().then((l) => { limits = l; renderLimits(); });
setInterval(renderList, 15000);

(async () => {
  const cfg = await orch.config().catch(() => null);   // language before the first texts
  I18N.setLang(cfg && cfg.lang); document.documentElement.lang = I18N.lang();
  applyStatic();
  const initial = await orch.list();
  await sidebar.load();
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));   // wait for preview.js
  preview.apply();
  for (const s of initial) {
    sessions.set(s.id, s);
    const t = getTerm(s.id);
    if (!s.running) {
      t.term.write(`\x1b[2m${isShell(s) ? tr('Terminal “{name}” is not running.', { name: s.name }) : tr('{kind} session “{name}” is not running.', { kind: KIND_LABEL[s.kind] || 'Claude', name: s.name })}\r\n`
        + `${s.lastPrompt ? tr('Last prompt: {p}', { p: s.lastPrompt }) + '\r\n' : ''}`
        + `${tr(isShell(s) ? 'Enter = start' : 'Enter = resume conversation')}\x1b[0m\r\n`);
    }
  }
  const last = localStorage.getItem('active');
  const first = sessions.has(last) ? last : (ordered()[0] || [...sessions.values()][0] || {}).id;
  if (first) activate(first); else renderList();
})();


// ------------------------------------------------------------------ settings: main agent, subagents, CLI status
const CLI = [
  { key: 'claude', name: 'Claude Code', login: 'claude', loginHint: 'type /login in Claude' },
  { key: 'codex', name: 'OpenAI Codex', login: 'codex login', loginHint: 'codex login' },
  { key: 'agy', name: 'Google Antigravity', login: 'agy', loginHint: 'run agy and choose Google OAuth' },
];
let stConfig = null, stStatus = null;
async function openSettings(force) {
  $('#settings').hidden = false;
  stConfig = await orch.config();
  if (!stStatus || force) { stStatus = null; drawSettings(); stStatus = await orch.cliStatus(!!force); }
  drawSettings();
}
function drawSettings() {
  const list = $('#st-list'); list.textContent = '';
  for (const c of CLI) {
    const st = stStatus && stStatus[c.key];
    const row = document.createElement('div'); row.className = 'st-row' + (stConfig.main === c.key ? ' main' : '');
    const name = document.createElement('div'); name.className = 'st-name';
    const n = document.createElement('b'); n.textContent = c.name;
    const v = document.createElement('span'); v.className = 'st-ver'; v.textContent = st?.version ? 'v' + st.version : '';
    name.append(n, v);
    const badges = document.createElement('div'); badges.className = 'st-badges';
    const badge = (cls, text, title) => { const b = document.createElement('span'); b.className = 'st-badge ' + cls; b.textContent = text; if (title) b.title = title; badges.appendChild(b); };
    if (!st) badge('wait', tr('checking…'));
    else if (!st.installed) badge('bad', tr('not installed'));
    else {
      badge('ok', tr('installed'), st.path || '');
      badge(st.logged ? 'ok' : 'bad', tr(st.logged ? 'signed in' : 'not signed in'), st.logged ? '' : tr('Sign in: {hint}', { hint: tr(c.loginHint) }));
      if (st.detail || st.left) { const d = document.createElement('span'); d.className = 'st-detail'; d.textContent = st.left !== null && st.left !== undefined ? tr('{pct} % of the weekly limit left', { pct: st.left }) : st.detail; badges.appendChild(d); }
    }
    const ctl = document.createElement('div'); ctl.className = 'st-ctl';
    const mainL = document.createElement('label'); mainL.title = tr('Main agent of new sessions');
    const mainR = document.createElement('input'); mainR.type = 'radio'; mainR.name = 'st-main'; mainR.checked = stConfig.main === c.key;
    mainR.disabled = !!st && !st.installed;
    mainR.addEventListener('change', () => saveSettings({ main: c.key }));
    mainL.append(mainR, document.createTextNode(tr('main')));
    const subL = document.createElement('label'); subL.title = tr('Available as a subagent to the other main agents');
    const subC = document.createElement('input'); subC.type = 'checkbox'; subC.checked = !!stConfig.sub[c.key];
    subC.disabled = !!st && !st.installed;
    subC.addEventListener('change', () => saveSettings({ sub: { ...stConfig.sub, [c.key]: subC.checked } }));
    subL.append(subC, document.createTextNode(tr('subagent')));
    ctl.append(mainL, subL);
    if (st && st.installed && !st.logged) {
      const b = document.createElement('button'); b.textContent = tr('Sign in'); b.title = tr('Opens a terminal with: {cmd}', { cmd: c.login });
      b.addEventListener('click', () => loginCli(c));
      ctl.appendChild(b);
    }
    row.append(name, badges, ctl);
    list.appendChild(row);
  }
  const opt = document.createElement('label'); opt.className = 'st-opt';
  const pc = document.createElement('input'); pc.type = 'checkbox'; pc.checked = !!stConfig.peers;
  pc.addEventListener('change', () => saveSettings({ peers: pc.checked }));
  const txt = document.createElement('span');
  txt.innerHTML = '<b>' + tr('Agents in the same folder can message each other') + '</b>' + tr(' – each session gets a <code>peer</code> agent: “call agent XY” puts the message into XY’s chat and returns its reply.');
  opt.append(pc, txt); list.appendChild(opt);
  $('#st-hint').textContent = stStatus ? tr('Changing the main agent applies to new sessions; subagents to sessions started afterwards.') : '';
  $('#st-lang').value = stConfig.lang === 'cs' ? 'cs' : 'en';
}
async function saveSettings(patch) {
  stConfig = await orch.setConfig({ ...stConfig, ...patch });
  drawSettings();
}
async function loginCli(c) {
  const folders = await orch.folders();
  const cwd = (folders[0] && folders[0].path) || (IS_WIN ? 'C:\\' : '/');
  const s = await orch.create({ cwd, kind: 'shell', name: tr('sign in {name}', { name: c.name }) });
  sessions.set(s.id, s);
  $('#settings').hidden = true;
  activate(s.id);
  setTimeout(() => orch.write(s.id, c.login + '\r'), 800);
}
$('#btn-settings').addEventListener('click', () => openSettings(false));
$('#st-refresh').addEventListener('click', () => openSettings(true));
$('#st-close').addEventListener('click', () => { $('#settings').hidden = true; focusTerm(); });
$('#settings').addEventListener('mousedown', (e) => { if (e.target.id === 'settings') $('#settings').hidden = true; });
$('#settings').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); $('#settings').hidden = true; focusTerm(); } });


// ------------------------------------------------------------------ conversation history (search, resume, fork)
// every past Claude / Codex / Antigravity conversation on this computer (src/history.js)
const AGENT_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
let hiAll = [], hiShown = [], hiSel = 0, hiLoading = false;
async function openHistory() {
  $('#history').hidden = false;
  $('#hi-q').value = '';
  $('#hi-q').focus();
  hiLoading = true; drawHistory();
  try { hiAll = await orch.history.list(); } catch { hiAll = []; }
  hiLoading = false; filterHistory();
}
function closeHistory() { $('#history').hidden = true; focusTerm(); }
function hiAgent() { return document.querySelector('input[name=hi-agent]:checked').value; }
function filterHistory() {
  const words = $('#hi-q').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const agent = hiAgent();
  const act = activeId && sessions.get(activeId);
  const here = $('#hi-here').checked && act && !isRemote(act) ? ((act.worktree && act.worktree.base) || act.cwd).toLowerCase() : null;
  hiShown = hiAll.filter((e) => {
    if (agent && e.agent !== agent) return false;
    if (here && e.cwd.toLowerCase() !== here) return false;
    if (!words.length) return true;
    const hay = (e.title + '\n' + e.cwd + '\n' + e.prompts.join('\n')).toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  hiSel = 0; drawHistory();
}
function snippet(e, words) {          // the first prompt that contains the search words, around the match
  if (!words.length) return '';
  const p = e.prompts.find((x) => words.every((w) => x.toLowerCase().includes(w))) || e.prompts.find((x) => x.toLowerCase().includes(words[0]));
  if (!p) return '';
  const i = Math.max(0, p.toLowerCase().indexOf(words[0]) - 40);
  return (i ? '…' : '') + p.slice(i, i + 160).replace(/\s+/g, ' ');
}
function markText(el, text, words) {   // text with the search words highlighted (DOM nodes, no HTML strings)
  const low = text.toLowerCase(); let pos = 0;
  while (pos < text.length) {
    let best = -1, len = 0;
    for (const w of words) { const k = low.indexOf(w, pos); if (k >= 0 && (best < 0 || k < best)) { best = k; len = w.length; } }
    if (best < 0) { el.append(text.slice(pos)); break; }
    el.append(text.slice(pos, best));
    const m = document.createElement('mark'); m.textContent = text.slice(best, best + len); el.append(m);
    pos = best + len;
  }
}
function drawHistory() {
  const list = $('#hi-list'); list.textContent = '';
  $('#hi-count').textContent = hiLoading ? tr('loading…') : tr('{n} of {total}', { n: hiShown.length, total: hiAll.length });
  if (hiLoading) { const d = document.createElement('div'); d.className = 'hi-empty'; d.textContent = tr('Reading conversations… (the first time can take a while)'); list.appendChild(d); drawHiDetail(); return; }
  if (!hiShown.length) { const d = document.createElement('div'); d.className = 'hi-empty'; d.textContent = tr('No conversations found.'); list.appendChild(d); }
  const words = $('#hi-q').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  hiShown.slice(0, 300).forEach((e, i) => {
    const row = document.createElement('div'); row.className = 'hi-item' + (i === hiSel ? ' sel' : '');
    const t = document.createElement('div'); t.className = 'hi-title'; markText(t, e.title, words);
    const meta = document.createElement('div'); meta.className = 'hi-meta';
    const k = document.createElement('span'); k.className = 'hi-agent a-' + e.agent; k.textContent = AGENT_NAME[e.agent];
    const f = document.createElement('span'); f.className = 'hi-folder'; const fi = document.createElement('span'); fi.textContent = e.cwd || '?'; f.appendChild(fi);
    const w = document.createElement('span'); w.className = 'hi-when'; w.textContent = ago(e.updated) + ' · ' + tr('{n} prompts', { n: e.count });
    meta.append(k, f, w);
    if (e.orchId) { const o = document.createElement('span'); o.className = 'hi-open'; o.textContent = tr('in Orch'); meta.appendChild(o); }
    row.append(t, meta);
    const sn = snippet(e, words);
    if (sn) { const s = document.createElement('div'); s.className = 'hi-snip'; markText(s, sn, words); row.appendChild(s); }
    row.addEventListener('click', () => { hiSel = i; drawHistory(); });
    row.addEventListener('dblclick', () => { hiSel = i; openHistoryEntry(false); });
    list.appendChild(row);
  });
  const cur = list.children[hiSel]; if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  drawHiDetail();
}
function drawHiDetail() {
  const box = $('#hi-detail'); box.textContent = '';
  const e = hiShown[hiSel];
  $('#hi-open').disabled = !e; $('#hi-fork').disabled = !e || e.agent !== 'claude';
  $('#hi-open').textContent = e && e.orchId ? tr('Open') : tr('Resume');
  if (!e) return;
  const h = document.createElement('div'); h.className = 'hi-dtitle'; h.textContent = e.title;
  const info = document.createElement('div'); info.className = 'hi-dinfo';
  const fmt = (t) => (t ? new Date(t).toLocaleString(I18N.lang() === 'cs' ? 'cs-CZ' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '?');
  info.textContent = [AGENT_NAME[e.agent], e.cwd, e.branch ? tr('branch {b}', { b: e.branch }) : '', tr('started {t}', { t: fmt(e.started) }), tr('last activity {t}', { t: fmt(e.updated) })].filter(Boolean).join('  ·  ');
  box.append(h, info);
  const words = $('#hi-q').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  for (const p of e.prompts) {
    const d = document.createElement('div'); d.className = 'hi-prompt'; markText(d, p.length > 600 ? p.slice(0, 600) + '…' : p, words);
    box.appendChild(d);
  }
  if (e.count > e.prompts.length) { const m = document.createElement('div'); m.className = 'hi-empty'; m.textContent = tr('…and {n} more', { n: e.count - e.prompts.length }); box.appendChild(m); }
}
async function openHistoryEntry(fork) {
  const e = hiShown[hiSel]; if (!e) return;
  if (!fork && e.orchId && sessions.has(e.orchId)) { closeHistory(); activate(e.orchId); if (!sessions.get(e.orchId).running) orch.start(e.orchId); return; }
  try {
    const s = await orch.history.open(e, { fork });
    sessions.set(s.id, s); closeHistory(); activate(s.id);
  } catch (err) {
    $('#hi-count').textContent = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
}
$('#btn-history').addEventListener('click', openHistory);
$('#hi-q').addEventListener('input', filterHistory);
$('#hi-here').addEventListener('change', filterHistory);
for (const r of document.querySelectorAll('input[name=hi-agent]')) r.addEventListener('change', filterHistory);
$('#hi-open').addEventListener('click', () => openHistoryEntry(false));
$('#hi-fork').addEventListener('click', () => openHistoryEntry(true));
$('#history').addEventListener('mousedown', (e) => { if (e.target.id === 'history') closeHistory(); });
$('#history').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeHistory(); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); hiSel = Math.min(Math.min(hiShown.length, 300) - 1, hiSel + 1); drawHistory(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); hiSel = Math.max(0, hiSel - 1); drawHistory(); }
  else if (e.key === 'Enter') { e.preventDefault(); openHistoryEntry(false); }
});

// ------------------------------------------------------------------ Git panel (status, diff, commit, push, pull request)
// opened from the branch in the top bar; works for local sessions and over SSH (src/gitpanel.js)
let gitId = null, gitSt = null, gitBusy = false, gitDiffPath = null;
async function openGit(id) {
  gitId = id; gitSt = null; gitDiffPath = null;
  $('#git').hidden = false; $('#git-diff').hidden = true; $('#git-prform').hidden = true;
  $('#git-msg').value = ''; $('#git-pr-title').value = ''; $('#git-pr-body').value = ''; $('#git-pr-base').value = ''; $('#git-pr-draft').checked = false;
  gitNote('');
  $('#git-msg').focus();
  await loadGit();
}
function closeGit() { $('#git').hidden = true; gitId = null; focusTerm(); }
function gitNote(text, kind, url) {
  const n = $('#git-note'); n.textContent = text || ''; n.hidden = !text; n.className = kind || '';
  if (url) {
    const a = document.createElement('a'); a.href = '#'; a.textContent = url;
    a.addEventListener('click', (e) => { e.preventDefault(); orch.openExternal(url); });
    n.append(' ', a);
  }
}
async function loadGit() {
  const id = gitId;
  $('#git-head').textContent = tr('loading…');
  const r = await orch.git.status(id);
  if (id !== gitId) return;
  if (!r.ok) { $('#git-head').textContent = ''; gitNote(r.error, 'err'); return; }
  gitSt = r.value; drawGit();
}
function drawGit() {
  const st = gitSt, head = $('#git-head'); head.textContent = '';
  const box = $('#git-files'); box.textContent = '';
  if (!st.repo) { gitNote(tr('This folder is not a git repository.'), 'err'); setGitButtons(); return; }
  const b = document.createElement('span'); b.className = 'git-branch'; b.textContent = st.branch; head.appendChild(b);
  const info = [];
  if (st.upstream) info.push('→ ' + st.upstream);
  if (st.ahead) info.push('↑' + st.ahead);
  if (st.behind) info.push('↓' + st.behind);
  if (!st.upstream && st.hasRemote) info.push(tr('not pushed yet'));
  if (!st.hasRemote) info.push(tr('no remote'));
  if (info.length) { const i = document.createElement('span'); i.className = 'git-info'; i.textContent = info.join('  '); head.appendChild(i); }
  if (st.pr) {
    const a = document.createElement('a'); a.href = '#'; a.className = 'git-prlink';
    a.textContent = tr('PR #{n} · {state}', { n: st.pr.number, state: String(st.pr.state).toLowerCase() });
    a.title = st.pr.title || ''; a.addEventListener('click', (e) => { e.preventDefault(); orch.openExternal(st.pr.url); });
    head.appendChild(a);
  }
  if (!st.files.length) { const d = document.createElement('div'); d.className = 'git-empty'; d.textContent = tr('No uncommitted changes.'); box.appendChild(d); }
  for (const f of st.files) {
    const code = (f.x + f.y).trim() || '?';
    const kind = code === '??' ? 'new' : /D/.test(code) ? 'del' : /A/.test(code) ? 'add' : /R/.test(code) ? 'ren' : 'mod';
    const file = f.path.includes(' -> ') ? f.path.split(' -> ').pop() : f.path;
    const row = document.createElement('div'); row.className = 'git-file' + (file === gitDiffPath ? ' sel' : '');
    const c = document.createElement('span'); c.className = 'git-code c-' + kind; c.textContent = tr({ new: 'new file', del: 'deleted', add: 'added', ren: 'renamed', mod: 'modified' }[kind]);
    const p = document.createElement('span'); p.className = 'git-path'; p.textContent = f.path;
    row.append(c, p);
    row.addEventListener('click', () => showDiff(file, code === '??'));
    box.appendChild(row);
  }
  if (st.more) { const d = document.createElement('div'); d.className = 'git-empty'; d.textContent = tr('…and {n} more', { n: st.more }); box.appendChild(d); }
  if (!$('#git-pr-title').value) $('#git-pr-title').value = st.lastSubject || '';
  setGitButtons();
}
async function showDiff(file, untracked) {
  const pre = $('#git-diff');
  if (gitDiffPath === file && !pre.hidden) { pre.hidden = true; gitDiffPath = null; drawGit(); return; }
  gitDiffPath = file; drawGit();
  pre.hidden = false; pre.textContent = tr('loading…');
  const r = await orch.git.diff(gitId, file, untracked);
  if (gitDiffPath !== file) return;
  pre.textContent = '';
  const text = r.ok ? r.value : r.error;
  for (const line of (text || tr('(no differences)')).split('\n')) {
    const el = document.createElement('div');
    el.className = /^(\+\+\+|---|diff |index |new file|deleted file)/.test(line) ? 'd-meta' : line[0] === '+' ? 'd-add' : line[0] === '-' ? 'd-del' : line.startsWith('@@') ? 'd-hunk' : '';
    el.textContent = line || ' ';
    pre.appendChild(el);
  }
  pre.scrollTop = 0;
}
function setGitButtons() {
  const st = gitSt || {}, s = sessions.get(gitId) || {};
  const changes = !!(st.repo && st.files && st.files.length);
  const set = (sel, on, why) => { const b = $(sel); b.disabled = gitBusy || !on; b.title = !on && why ? tr(why) : (b.dataset.title ? tr(b.dataset.title) : ''); };
  set('#git-commit', changes, 'Nothing to commit');
  set('#git-commit-push', changes && st.hasRemote, st.hasRemote ? 'Nothing to commit' : 'The repository has no remote');
  set('#git-push', st.repo && st.hasRemote && (!st.upstream || st.ahead > 0), st.hasRemote ? 'Nothing to push' : 'The repository has no remote');
  set('#git-pr-open', st.repo && st.hasRemote && st.gh && !st.pr, !st.gh ? 'Needs the GitHub CLI (gh), installed and signed in' : st.pr ? 'This branch already has a pull request' : 'The repository has no remote');
  set('#git-pr-create', st.repo && st.gh && !st.pr);
  $('#git-agent').hidden = isShell(s) || !s.running;
  $('#git-agent').disabled = !changes;
}
async function gitAction(btn, call, done) {
  if (gitBusy) return;
  gitBusy = true; setGitButtons();
  const label = btn.textContent; btn.textContent = tr('Working…'); gitNote('');
  try {
    const r = await call();
    if (!r.ok) gitNote(r.error, 'err');
    else done(r.value);
  } finally {
    gitBusy = false; btn.textContent = label;
    if (gitId) { await loadGit(); orch.git.refreshBranch(gitId); }
  }
}
function gitCommit(push) {
  const msg = $('#git-msg').value.trim();
  if (!msg) { gitNote(tr('Write a commit message first.'), 'err'); $('#git-msg').focus(); return; }
  gitAction($(push ? '#git-commit-push' : '#git-commit'), () => orch.git.commit(gitId, msg, push), (v) => { $('#git-msg').value = ''; gitNote(v, 'ok'); });
}
$('#git-commit').addEventListener('click', () => gitCommit(false));
$('#git-commit-push').addEventListener('click', () => gitCommit(true));
$('#git-push').addEventListener('click', () => gitAction($('#git-push'), () => orch.git.push(gitId), (v) => gitNote(v || tr('Pushed.'), 'ok')));
$('#git-pr-open').addEventListener('click', () => { $('#git-prform').hidden = !$('#git-prform').hidden; if (!$('#git-prform').hidden) $('#git-pr-title').focus(); });
$('#git-pr-create').addEventListener('click', () => gitAction($('#git-pr-create'),
  () => orch.git.pr(gitId, { title: $('#git-pr-title').value, body: $('#git-pr-body').value, base: $('#git-pr-base').value, draft: $('#git-pr-draft').checked }),
  (v) => { $('#git-prform').hidden = true; gitNote(tr('Pull request created:'), 'ok', v.url); if (v.url) orch.openExternal(v.url); }));
$('#git-agent').addEventListener('click', () => {
  const id = gitId;
  const text = 'Review the uncommitted changes in this repository (git status, git diff) and commit them with a clear, concise commit message. Do not push.';
  closeGit(); activate(id);
  userWrite(id, '\x1b[200~' + text + '\x1b[201~');      // into the prompt only – the user sends it with Enter
});
$('#git-refresh').addEventListener('click', () => { gitNote(''); loadGit(); });
$('#git-close').addEventListener('click', closeGit);
$('#git').addEventListener('mousedown', (e) => { if (e.target.id === 'git') closeGit(); });
$('#git').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.preventDefault(); closeGit(); }
  else if (e.key === 'Enter' && modKey(e) && e.target.id === 'git-msg') { e.preventDefault(); gitCommit(e.shiftKey); }
});

// ------------------------------------------------------------------ updates (installed version from GitHub Releases)
function renderUpdate(u) {
  const box = $('#update'); box.textContent = '';
  if (!u) { box.hidden = true; return; }
  box.hidden = false;
  if (u.status === 'ready') {
    const t = document.createElement('span'); t.textContent = tr('New version {v} is ready', { v: u.version });
    const b = document.createElement('button'); b.className = 'primary'; b.textContent = tr('Restart and update');
    b.title = tr('Orch closes, installs the new version and starts again. Running sessions resume after the restart.');
    b.addEventListener('click', () => { b.disabled = true; b.textContent = tr('Installing…'); orch.installUpdate(); });
    box.append(t, b);
  } else if (u.status === 'available') {          // macOS (unsigned app): download manually
    const t = document.createElement('span'); t.textContent = tr('New version {v} is available', { v: u.version });
    const b = document.createElement('button'); b.className = 'primary'; b.textContent = tr('Download');
    b.addEventListener('click', () => orch.openExternal(u.url));
    box.append(t, b);
  } else {
    box.textContent = tr('Downloading new version {v}{pct}…', { v: u.version || '', pct: u.pct ? ` (${u.pct} %)` : '' });
  }
}
let updateState = null;
orch.onUpdateState((u) => { updateState = u; renderUpdate(u); });
orch.update().then((u) => { updateState = u; renderUpdate(u); });

// ------------------------------------------------------------------ language (English by default, Czech in Settings)
// static texts in index.html are English; the original is remembered so switching back works
function applyStatic() {
  const skip = '#list, #topbar, #st-list, #f-list, #counts, #limits, #update, #pv-body, #terms .term, #model-menu, #git-head, #git-files, #git-diff, #git-note, #hi-count, #hi-list, #hi-detail';
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest(skip)) continue;
    for (const a of ['title', 'placeholder']) {
      if (!el.hasAttribute(a)) continue;
      const k = 'i18n' + a[0].toUpperCase() + a.slice(1);
      if (el.dataset[k] === undefined) el.dataset[k] = el.getAttribute(a);
      el.setAttribute(a, tr(el.dataset[k]));
    }
    for (const n of el.childNodes) {
      if (n.nodeType !== 3 || !n.textContent.trim()) continue;
      if (n.i18n === undefined) n.i18n = n.textContent.trim();
      n.textContent = n.textContent.replace(n.textContent.trim(), tr(n.i18n));
    }
  }
}
function setLanguage(lang) {
  I18N.setLang(lang);
  document.documentElement.lang = I18N.lang();
  applyStatic();
  renderList();
  renderUpdate(updateState);
  preview.load(true);
}
$('#st-lang').addEventListener('change', async (e) => {
  setLanguage(e.target.value);
  await saveSettings({ lang: e.target.value });   // also redraws open settings
});
orch.version().then((v) => { $('#st-version').textContent = 'v' + v; });
