/* global orch, sessions, statusOf, renderList, renameInline, startRename, activeId */
'use strict';
// Sidebar layout: custom session order, folders (one level) and mouse dragging.
// layout = array of items "idSession" | { group, name, collapsed, items: [idSession] }
const sidebar = (() => {
  let layout = [];
  let drag = null;             // { type: 'session' | 'group', id }
  let mark = null;             // highlighted target

  // normalized copy: each existing session exactly once, new ones at the end
  function view() {
    const seen = new Set();
    const take = (id) => sessions.has(id) && !seen.has(id) && !!seen.add(id);
    const out = [];
    for (const n of layout) {
      if (typeof n === 'string') { if (take(n)) out.push(n); }
      else out.push({ ...n, items: n.items.filter(take) });
    }
    for (const s of [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)) if (take(s.id)) out.push(s.id);
    return out;
  }
  function commit(next) { layout = next; orch.setLayout(layout); renderList(); }
  async function load() { layout = await orch.layout(); }
  const groupOf = (v, id) => v.find((n) => n.group && n.items.includes(id));

  function visible() {
    return view().flatMap((n) => (typeof n === 'string' ? [n] : n.collapsed ? [] : n.items)).map((id) => sessions.get(id));
  }
  function reveal(id) {        // an activated session must not stay hidden
    const v = view(), g = groupOf(v, id);
    if (g && g.collapsed) { g.collapsed = false; commit(v); }
  }

  // ---------------- rendering
  function draw(list, itemEl) {
    for (const n of view()) list.appendChild(typeof n === 'string' ? itemEl(sessions.get(n)) : groupEl(n, itemEl));
  }
  function groupEl(g, itemEl) {
    const el = document.createElement('div');
    el.className = 'grp' + (g.collapsed ? ' collapsed' : '') + (g.items.includes(activeId) ? ' has-active' : '');
    el.dataset.gid = g.group;
    const head = document.createElement('div'); head.className = 'grp-head';
    const chev = document.createElement('span'); chev.className = 'grp-chev'; chev.textContent = '▶';
    const name = document.createElement('span'); name.className = 'grp-name'; name.textContent = g.name;
    const info = document.createElement('span'); info.className = 'grp-info';
    const add = (cls, t) => { const x = document.createElement('span'); x.className = cls; x.textContent = t; info.appendChild(x); };
    if (g.collapsed) {
      const c = { waiting: 0, running: 0, done: 0 };
      for (const id of g.items) { const st = statusOf(sessions.get(id)); if (st in c) c[st]++; }
      if (c.waiting) add('waiting', I18N.t('{n} waiting', { n: c.waiting }));
      if (c.running) add('running', I18N.t('{n} working', { n: c.running }));
      if (c.done) add('done', I18N.t('{n} done', { n: c.done }));
    }
    add('', String(g.items.length));
    const actions = document.createElement('span'); actions.className = 'grp-actions';
    const btn = (act, label, title, fn) => {
      const b = document.createElement('button'); b.textContent = label; b.title = title; b.dataset.act = act;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      actions.appendChild(b);
    };
    btn('rename', '✎', I18N.t('Rename folder'), () => renameGroup(g.group));
    btn('delete', '✕', I18N.t('Delete folder (sessions stay in the list)'), () => removeGroup(g.group));
    head.append(chev, name, info, actions);
    head.addEventListener('click', (e) => {
      if (e.target.tagName === 'INPUT') return;
      const v = view(), x = v.find((n) => n.group === g.group);
      x.collapsed = !x.collapsed; commit(v);
    });
    makeDraggable(head, { type: 'group', id: g.group });
    const box = document.createElement('div'); box.className = 'grp-items';
    for (const id of g.items) box.appendChild(itemEl(sessions.get(id)));
    if (!g.items.length) { const e = document.createElement('div'); e.className = 'grp-empty'; e.textContent = I18N.t('Drag sessions here'); box.appendChild(e); }
    el.append(head, box);
    return el;
  }

  // ---------------- folders
  function addGroup() {
    const g = { group: 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: I18N.t('New folder'), collapsed: false, items: [] };
    commit([g, ...view()]);
    document.querySelector('#list').scrollTop = 0;
    renameGroup(g.group);
  }
  function renameGroup(gid) {
    const g = view().find((n) => n.group === gid);
    if (g) renameInline(document.querySelector(`.grp[data-gid="${gid}"] .grp-name`), g.name, (name) => {
      const v = view(); v.find((n) => n.group === gid).name = name.slice(0, 80); commit(v);
    });
  }
  function removeGroup(gid) { commit(view().flatMap((n) => (n.group === gid ? n.items : [n]))); }

  // ---------------- dragging
  function makeDraggable(el, what) {
    el.draggable = true;
    el.addEventListener('dragstart', (e) => {
      if (e.target.tagName === 'INPUT') { e.preventDefault(); return; }
      e.stopPropagation();
      drag = what;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('application/x-orch', what.id);
      setTimeout(() => el.classList.add('drag-src'), 0);
    });
    el.addEventListener('dragend', finish);
  }
  function finish() {
    if (!drag && !mark) return;
    drag = null; clearMark(); renderList();
  }
  function clearMark() { if (mark) mark.el.classList.remove('drop-before', 'drop-after', 'drop-into', 'drop-end'); mark = null; }

  // where it would be dropped: { el, pos, type, id }
  function target(e) {
    const list = document.querySelector('#list');
    const frac = (el) => { const r = el.getBoundingClientRect(); return (e.clientY - r.top) / r.height; };
    const grp = e.target.closest('.grp'), item = e.target.closest('.item');
    if (drag.type === 'group' && grp) {          // no folder inside a folder: always before / after
      if (grp.dataset.gid === drag.id) return null;
      return { el: grp, type: 'group', id: grp.dataset.gid, pos: frac(grp) < 0.5 ? 'before' : 'after' };
    }
    if (item) {
      if (item.dataset.id === drag.id) return null;
      return { el: item, type: 'session', id: item.dataset.id, pos: frac(item) < 0.5 ? 'before' : 'after' };
    }
    if (grp) {
      const head = e.target.closest('.grp-head');
      if (head && frac(head) < 0.25) return { el: head, type: 'group', id: grp.dataset.gid, pos: 'before' };
      return { el: grp.querySelector('.grp-head'), type: 'group', id: grp.dataset.gid, pos: 'into' };
    }
    return { el: list, type: 'end', pos: 'end' };
  }

  function move(t) {
    const v = view();
    let node;                                    // take out
    if (drag.type === 'group') {
      const i = v.findIndex((n) => n.group === drag.id); if (i < 0) return;
      [node] = v.splice(i, 1);
    } else {
      node = drag.id;
      const g = groupOf(v, node), arr = g ? g.items : v;
      const i = arr.indexOf(node); if (i < 0) return;
      arr.splice(i, 1);
    }
    if (t.type === 'end') v.push(node);          // insert
    else if (t.pos === 'into') v.find((n) => n.group === t.id).items.push(node);
    else {
      const g = t.type === 'session' ? groupOf(v, t.id) : null, arr = g ? g.items : v;
      const i = t.type === 'session' ? arr.indexOf(t.id) : arr.findIndex((n) => n.group === t.id);
      arr.splice(i + (t.pos === 'after' ? 1 : 0), 0, node);
    }
    drag = null; clearMark(); commit(v);
  }

  function init() {
    const list = document.querySelector('#list');
    list.addEventListener('dragover', (e) => {
      if (!drag) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'move';
      clearMark();
      mark = target(e);
      if (mark) mark.el.classList.add('drop-' + mark.pos);
    });
    list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) clearMark(); });
    list.addEventListener('drop', (e) => {
      if (!drag) return;
      e.preventDefault();
      const t = target(e);
      if (t) move(t); else finish();
    });
    window.addEventListener('dragend', finish);
    // double click = rename. Native dblclick never fires: the first click redraws the list and the element under the mouse is different.
    let last = { key: '', at: 0 };
    list.addEventListener('click', (e) => {
      if (e.target.closest('button, input, .agent')) return;
      const item = e.target.closest('.item'), grp = item ? null : e.target.closest('.grp-head')?.closest('.grp');
      const key = item ? 's' + item.dataset.id : grp ? 'g' + grp.dataset.gid : '';
      const dbl = key && key === last.key && e.timeStamp - last.at < 400;
      last = { key: dbl ? '' : key, at: e.timeStamp };
      if (!dbl) return;
      if (item) { e.stopPropagation(); startRename(item.dataset.id); }   // without activation (it would take focus)
      else setTimeout(() => renameGroup(grp.dataset.gid), 0);            // the second click reverts the collapse
    }, true);
    document.querySelector('#btn-group').addEventListener('click', addGroup);
  }
  init();

  return { load, draw, visible, reveal, makeDraggable, dragging: () => !!drag, state: view };
})();
