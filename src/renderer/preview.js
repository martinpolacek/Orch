/* global markdownit, texmath, katex, orch, sessions, terms, fitActive, renderTopbar, isShell, $ */
'use strict';
// "Preview" panel: Claude's replies from the conversation transcript rendered as markdown + LaTeX (KaTeX).
// The text is untrusted (model output): HTML is disabled, KaTeX without trust, images are not loaded, links only http(s)/mailto.
const preview = (() => {
  const md = markdownit({ html: false, linkify: true, breaks: false, typographer: false })
    .use(texmath, {
      engine: katex, delimiters: ['dollars', 'brackets'],
      katexOptions: { throwOnError: false, trust: false, strict: 'ignore', maxSize: 30, maxExpand: 500, errorColor: '#f08a75' },
    });
  md.renderer.rules.image = (tokens, i) => `<span class="pv-img">[${I18N.t('image')}: ${md.utils.escapeHtml(tokens[i].content || '')}]</span>`;

  let open = localStorage.getItem('previewOpen') === '1';
  let current = null;      // id of the displayed session
  let agent = null;        // agent id, or null = main conversation
  let signature = '';
  let mtime = 0;
  let seq = 0;

  const panel = () => $('#preview');
  const body = () => $('#pv-body');

  function note(text) {
    signature = '';
    const d = document.createElement('div'); d.className = 'pv-note'; d.textContent = text;
    body().replaceChildren(d);
  }

  function draw(items, keepScroll) {
    const sig = JSON.stringify(items);
    if (sig === signature) return;
    signature = sig;
    const b = body();
    const atEnd = !keepScroll || b.scrollHeight - b.scrollTop - b.clientHeight < 60;
    const top = b.scrollTop;
    const opened = new Set([...b.querySelectorAll('details[open]')].map((d) => d.dataset.n));
    let toolNo = 0;
    const toolEl = (it, n) => {
      const d = document.createElement('details'); d.className = 'pv-tool' + (it.error ? ' err' : ''); d.dataset.n = String(n); d.open = keepScroll && opened.has(String(n));
      const s = document.createElement('summary');
      const name = document.createElement('b'); name.textContent = I18N.t(it.name);
      const arg = document.createElement('span'); arg.textContent = it.text.split('\n')[0];
      const st = document.createElement('i'); st.textContent = it.result === null ? '…' : it.error ? I18N.t('error') : '';
      s.append(name, arg, st); d.appendChild(s);
      for (const [cls, t] of [['in', it.text], ['out', it.result]]) if (t) { const p = document.createElement('pre'); p.className = cls; p.textContent = t; d.appendChild(p); }
      return d;
    };
    const frag = document.createDocumentFragment();
    let last = null;
    resetIndex();
    for (const it of items) {
      const el = document.createElement('div');
      if (it.role === 'tool') { frag.appendChild(toolEl(it, toolNo++)); continue; }
      if (it.role === 'user') { el.className = 'pv-user'; el.textContent = it.text; addSegment(it.text, el); }
      else {
        el.className = 'pv-md';
        try { renderBlocks(el, it.text); } catch { el.textContent = it.text; addSegment(it.text, el); }
      }
      frag.appendChild(el);
      if (it.role === 'assistant') last = el;
    }
    b.replaceChildren(frag);
    if (!atEnd) b.scrollTop = top;
    else if (agent) b.scrollTop = b.scrollHeight;                                   // agent: follow the end
    else if (last) b.scrollTop = Math.max(0, last.offsetTop - b.offsetTop - 12);   // start of the last reply
    lastAnchor = '';
    requestAnimationFrame(sync);
  }

  // ---------------- scroll sync with the terminal: text visible in the terminal is looked up in the conversation.
  // Only letters and digits are compared, so line wrapping and markdown markup don't matter.
  let index = '';            // normalized text of the whole conversation
  let segments = [];         // { start, len, el }
  let hits = new Map();      // line -> positions in the index (cache)
  let lastAnchor = '';
  let hover = false;
  const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  function resetIndex() { index = ''; segments = []; hits = new Map(); }
  function addSegment(text, el) {
    const n = norm(text); if (!n) return;
    segments.push({ start: index.length, len: n.length, el });
    index += n + '\u0000';
  }
  // each top-level block separately => we know which source lines it came from
  function renderBlocks(root, text) {
    const env = {}, tokens = md.parse(text, env), lines = text.split('\n');
    for (let i = 0; i < tokens.length;) {
      let j = i, depth = 0;
      do { depth += tokens[j].nesting; j++; } while (depth > 0 && j < tokens.length);
      const group = tokens.slice(i, j), map = group[0].map;
      const el = document.createElement('div'); el.className = 'pv-b';
      el.innerHTML = md.renderer.render(group, md.options, env);
      root.appendChild(el);
      addSegment(map ? lines.slice(map[0], map[1]).join('\n') : group.map((t) => t.content).join('\n'), el);
      i = j;
    }
  }
  function find(n) {
    let p = hits.get(n);
    if (!p) {
      p = [];
      for (let k = index.indexOf(n); k >= 0 && p.length < 6; k = index.indexOf(n, k + 1)) p.push(k);
      if (hits.size > 5000) hits.clear();
      hits.set(n, p);
    }
    return p;
  }
  function sync() {
    if (!open || hover || !index || !current || agent) return;
    const t = terms.get(current); if (!t) return;
    const buf = t.term.buffer.active, rows = t.term.rows;
    const found = [];
    for (let r = 0; r < rows; r++) {
      const line = buf.getLine(buf.viewportY + r); if (!line) continue;
      const n = norm(line.translateToString(true));
      if (n.length < 8) continue;
      const pos = find(n);
      if (pos.length) found.push({ r, pos, n });
    }
    if (!found.length) return;
    // anchor: first lines that occur only once in the conversation; of those, the one closest to the top third of the terminal
    const unique = found.filter((f) => f.pos.length === 1);
    const pool = unique.length ? unique : found;
    const want = rows * 0.3;
    const a = pool.reduce((x, y) => (Math.abs(y.r - want) < Math.abs(x.r - want) ? y : x));
    const at = a.pos[a.pos.length - 1];        // repeated text => last occurrence
    const key = at + ':' + a.r + ':' + rows;
    if (key === lastAnchor) return;            // terminal didn't scroll => leave a manually scrolled preview alone
    lastAnchor = key;
    const seg = segments.find((s) => at >= s.start && at < s.start + s.len); if (!seg) return;
    const b = body(), br = b.getBoundingClientRect(), er = seg.el.getBoundingClientRect();
    const y = er.top - br.top + b.scrollTop + er.height * ((at - seg.start) / seg.len);
    b.scrollTop = y - b.clientHeight * (a.r / rows);
  }
  let timer = null;
  function rendered(id) {                      // called by xterm after every render
    if (!open || id !== current || timer) return;
    timer = setTimeout(() => { timer = null; sync(); }, 50);
  }
  $('#preview').addEventListener('mouseenter', () => { hover = true; });
  $('#preview').addEventListener('mouseleave', () => { hover = false; });

  // force = load even if the file hasn't changed (session switch, button, end of reply)
  async function load(force) {
    if (!open || !current) return;
    const s = sessions.get(current);
    if (!s || isShell(s)) { note(I18N.t('Preview is only for agent sessions.')); return; }
    const id = current, ag = agent, my = ++seq;
    const r = await orch.transcript(id, force ? 0 : mtime, ag);
    if (my !== seq || id !== current || ag !== agent || !open) return;
    showState();
    if (r.unchanged) return;
    if (!r.ok) { note(I18N.t(r.error || 'Could not load the conversation.')); return; }
    mtime = r.mtime || 0;
    if (!r.items.length) note(I18N.t('No reply yet.'));
    else draw(r.items, !!signature);
  }

  function show(id) {
    if (id !== current) { current = id; fillViews([]); setAgent(null); refreshViews(); }
  }

  // ---------------- selection: main conversation / agent
  const runningAgent = (a) => (sessions.get(current)?.agents || []).find((x) => x.id === a);
  function showState() {
    const el = $('#pv-state');
    el.textContent = !agent ? '' : I18N.t(runningAgent(agent) ? 'working' : 'finished');
    el.className = agent && runningAgent(agent) ? 'on' : '';
  }
  function setAgent(a) {
    agent = a; signature = ''; mtime = 0; seq++;
    body().replaceChildren();
    $('#pv-view').value = a || '';
    showState();
    for (const r of document.querySelectorAll('.agent')) r.classList.toggle('sel', r.dataset.agent === a);
    load(true);
  }
  function fillViews(list) {
    const sel = $('#pv-view');
    const opt = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; return o; };
    const known = new Map(list.map((a) => [a.id, a]));
    for (const a of sessions.get(current)?.agents || []) if (!known.has(a.id)) known.set(a.id, a);
    sel.replaceChildren(opt('', I18N.t('Conversation')), ...[...known.values()].map((a) => opt(a.id, (runningAgent(a.id) ? '● ' : '') + (a.desc || a.type))));
    if (agent && !known.has(agent)) sel.appendChild(opt(agent, 'agent'));
    sel.value = agent || '';
  }
  async function refreshViews() {
    if (!open || !current) return;
    const id = current, list = await orch.agentsList(id);
    if (id === current) fillViews(list);
  }
  let agentSig = '';
  function agentsChanged(id) {                 // agent start / end in the displayed session
    if (id !== current || !open) return;
    const sig = (sessions.get(id)?.agents || []).map((a) => a.id + a.desc).join();
    if (sig === agentSig) return;
    agentSig = sig; refreshViews(); showState();
    if (agent) load(true);
  }
  function showAgent(id, a) {
    if (!open) { open = true; apply(); renderTopbar(); }
    if (id !== current) show(id);
    setAgent(a); refreshViews();
  }
  $('#pv-view').addEventListener('change', (e) => setAgent(e.target.value || null));

  function apply() {
    panel().hidden = !open;
    $('#pv-split').hidden = !open;
    localStorage.setItem('previewOpen', open ? '1' : '0');
    if (open) { load(true); refreshViews(); }
    requestAnimationFrame(fitActive);
  }
  function toggle() { open = !open; apply(); return open; }

  $('#pv-close').addEventListener('click', () => { toggle(); focusTerminal(); });
  $('#pv-reload').addEventListener('click', () => { load(true); refreshViews(); });
  body().addEventListener('click', (e) => {
    const a = e.target.closest('a'); if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') || '';
    if (/^(https?|mailto):/i.test(href)) orch.openExternal(href);
  });
  function focusTerminal() { const t = terms.get(current); if (t) t.term.focus(); }

  // width change
  const saved = Number(localStorage.getItem('previewW'));
  if (saved) document.documentElement.style.setProperty('--preview-w', saved + 'px');
  const sp = $('#pv-split'); let drag = false;
  sp.addEventListener('mousedown', (e) => { drag = true; sp.classList.add('drag'); e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    const w = Math.round(Math.max(280, Math.min($('#work').clientWidth - 320, window.innerWidth - e.clientX)));
    document.documentElement.style.setProperty('--preview-w', w + 'px');
    localStorage.setItem('previewW', String(w));
  });
  window.addEventListener('mouseup', () => { if (drag) { drag = false; sp.classList.remove('drag'); fitActive(); } });

  // local session: continuously on file change; SSH only after a reply finishes, on switch and via the button
  setInterval(() => { const s = sessions.get(current); if (open && s && s.running && ['claude', 'codex', 'agy'].includes(s.kind)) load(false); }, 1500);

  // running agent over SSH: only while the preview is open, once every 5 s
  setInterval(() => { if (open && agent && sessions.get(current)?.kind === 'ssh' && runningAgent(agent)) load(true); }, 5000);

  return { show, showAgent, agentsChanged, agent: () => agent, toggle, apply, load, isOpen: () => open, rendered, finished: (id) => { if (id === current) load(true); } };
})();
