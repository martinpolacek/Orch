// Automatic smoke test (ORCH_SMOKE=<output folder>): shell session, Ctrl+V of an image, Claude session + hooks.
const { app, clipboard, ClipboardItem } = require('electron');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOT = require('path').resolve(__dirname, '..');                // project folder (working folder of the test sessions)
const ROOTJ = JSON.stringify(ROOT);                                          // string literal for code sent to the window
const PROJ = ROOT.replace(/[:\\/]/g, '-');                                  // folder name in ~/.claude/projects
module.exports = async function smoke(win, { sessions, ptys, out, token, port, sshCommand }) {
  const res = {};
  fs.mkdirSync(out, { recursive: true });
  const js = (code) => win.webContents.executeJavaScript(code);
  const bufferOf = (id) => js(`(() => { const b = terms.get(${JSON.stringify(id)}).term.buffer.active; let s=''; for (let i=0;i<b.length;i++) s += b.getLine(i).translateToString(true) + '\\n'; return s; })()`);
  let saved = [];
  if (process.env.ORCH_SMOKE_CLIP) { try { saved = await clipboard.read(); } catch { } }
  console.log('[smoke] start');
  res.console = [];
  win.webContents.on('console-message', (e) => { if (e.level !== 'info' && e.level !== 'debug') res.console.push(`${e.level}: ${e.message}`); });
  win.webContents.on('render-process-gone', (_e, d) => res.console.push('RENDER GONE ' + JSON.stringify(d)));
  try {
    if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once('did-finish-load', r));
    console.log('[smoke] loaded');
    await sleep(800);
    if (process.env.ORCH_SMOKE_DEMO) {      // README screenshots with demo data (src/demo.js)
      res.demo = await require('./demo')(win, { sessions, ptys, out });
      throw new Error('demo done');
    }
    if (process.env.ORCH_SMOKE_PLATFORM) {  // CI on every OS: the app starts, a terminal session runs a command, git worktree works
      const R = res.platform = { os: process.platform, path: process.env.PATH.split(path.delimiter).slice(0, 6) };
      const s = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'shell', name: 'ci-shell' }).then(s => { sessions.set(s.id, s); activate(s.id); return s; })`);
      await sleep(2500);
      // prints orch-42 while the typed line itself does not contain it
      ptys.get(s.id).write((process.platform === 'win32' ? 'echo orch-4^2' : 'echo orch-$((6*7))') + '\r');
      for (let i = 0; i < 40 && !/orch-42/.test(await bufferOf(s.id)); i++) await sleep(250);
      R.echo = /orch-42/.test(await bufferOf(s.id));
      R.running = sessions.get(s.id).running;
      R.platformClass = await js(`document.documentElement.className`);
      R.shellLabel = await js(`document.querySelector('input[name=kind][value=shell]').nextSibling.textContent`);
      fs.mkdirSync(out, { recursive: true });
      win.setSize(1300, 800); win.showInactive(); await sleep(800);
      fs.writeFileSync(path.join(out, 'platform.png'), (await win.webContents.capturePage()).toPNG());
      ptys.get(s.id)?.kill();
      if (!process.env.ORCH_SMOKE_WORKTREE) throw new Error('platform done');
    }
    if (process.env.ORCH_SMOKE_HISTORY) {   // history: index of the real conversations (read only), search, detail; nothing is resumed
      const R = res.history = {};
      win.setSize(1300, 800); win.showInactive();
      let t = Date.now();
      await js(`openHistory()`);
      for (let i = 0; i < 600 && await js(`hiLoading`); i++) await sleep(200);
      R.firstMs = Date.now() - t;
      R.total = await js(`hiAll.length`);
      R.byAgent = await js(`hiAll.reduce((m, e) => (m[e.agent] = (m[e.agent] || 0) + 1, m), {})`);
      R.noCwd = await js(`hiAll.filter(e => !e.cwd).length`);
      R.sample = await js(`hiAll.slice(0, 3).map(e => ({ agent: e.agent, title: e.title.slice(0, 60), cwd: e.cwd, count: e.count, prompts: e.prompts.length }))`);
      fs.writeFileSync(path.join(out, 'history.png'), (await win.webContents.capturePage()).toPNG());
      const word = process.env.ORCH_SMOKE_HISTORY_Q || 'orch';
      await js(`(() => { const q = document.querySelector('#hi-q'); q.value = ${JSON.stringify(word)}; q.dispatchEvent(new Event('input')); })()`); await sleep(400);
      R.search = await js(`({ shown: hiShown.length, count: document.querySelector('#hi-count').textContent, marks: document.querySelectorAll('#hi-list mark').length, fork: !document.querySelector('#hi-fork').disabled })`);
      fs.writeFileSync(path.join(out, 'history-search.png'), (await win.webContents.capturePage()).toPNG());
      await js(`closeHistory()`);
      t = Date.now(); await js(`orch.history.list()`); R.cachedMs = Date.now() - t;
      R.missingFolder = await js(`orch.history.open({ agent: 'claude', sessionId: 'abcdef12-0000', file: ${JSON.stringify(__filename)}, cwd: 'C:/does/not/exist', title: 'x' }, {}).then(() => 'opened', e => e.message)`);
      throw new Error('history done');
    }
    if (process.env.ORCH_SMOKE_GIT) {       // Git panel: status, diff, commit and push (throw-away repository + local bare "remote")
      const R = res.git = {};
      const { execFileSync } = require('child_process');
      const repo = path.join(out, 'git-repo'), remote = path.join(out, 'git-remote.git');
      const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
      for (const d of [repo, remote]) fs.rmSync(d, { recursive: true, force: true });
      fs.mkdirSync(repo, { recursive: true });
      execFileSync('git', ['init', '-q', '--bare', remote]);
      g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'app.js'), 'const a = 1;\nconsole.log(a);\n');
      g('add', '.'); g('commit', '-qm', 'Initial commit'); g('remote', 'add', 'origin', remote); g('push', '-q', '-u', 'origin', 'main');
      fs.writeFileSync(path.join(repo, 'app.js'), 'const a = 2;\nconsole.log(a * 21);\n'); fs.writeFileSync(path.join(repo, 'notes.md'), '# Notes\n');
      win.setSize(1300, 800); win.showInactive();
      const s = await js(`orch.create({ cwd: ${JSON.stringify(repo)}, kind: 'shell', name: 'git-test' }).then(s => { sessions.set(s.id, s); activate(s.id); return s; })`);
      for (let i = 0; i < 20 && !(sessions.get(s.id).stats || {}).branch; i++) await sleep(300);
      await sleep(500);
      R.pill = await js(`document.querySelector('#topbar .pill.branch')?.textContent`);
      await js(`document.querySelector('#topbar .pill.branch').click()`);
      for (let i = 0; i < 30 && !(await js(`document.querySelectorAll('#git-files .git-file').length`)); i++) await sleep(300);
      R.head = await js(`document.querySelector('#git-head').innerText`);
      R.files = await js(`[...document.querySelectorAll('#git-files .git-file')].map(e => e.innerText.replace(/\\s+/g, ' '))`);
      await js(`document.querySelector('#git-files .git-file').click()`); await sleep(1200);
      R.diff = await js(`[...document.querySelectorAll('#git-diff .d-add, #git-diff .d-del')].map(e => e.textContent)`);
      await js(`document.querySelector('#git-msg').value = 'Answer is 42'`);
      fs.writeFileSync(path.join(out, 'git-panel.png'), (await win.webContents.capturePage()).toPNG());
      R.buttons = await js(`Object.fromEntries(['#git-commit', '#git-commit-push', '#git-push', '#git-pr-open'].map(q => [q, !document.querySelector(q).disabled]))`);
      await js(`document.querySelector('#git-commit-push').click()`);
      for (let i = 0; i < 40 && !(await js(`!document.querySelector('#git-note').hidden && !document.querySelector('#git-commit-push').disabled`)); i++) await sleep(300);
      await sleep(800);
      R.note = await js(`document.querySelector('#git-note').innerText`);
      R.after = await js(`({ head: document.querySelector('#git-head').innerText, files: document.querySelector('#git-files').innerText })`);
      R.remoteLog = execFileSync('git', ['--git-dir', remote, 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim();
      fs.writeFileSync(path.join(out, 'git-done.png'), (await win.webContents.capturePage()).toPNG());
      ptys.get(s.id)?.kill();
      throw new Error('git done');
    }
    if (process.env.ORCH_SMOKE_MODELS) {    // model menu: real Codex (run it with a throw-away CODEX_HOME), Antigravity with a fake terminal; no prompt is sent
      const R = res.models = {};
      const wait = async (fn, ms) => { for (const e = Date.now() + ms; Date.now() < e;) { if (await fn()) return true; await sleep(100); } return false; };
      const pill = () => js(`document.querySelector('.pill.model')?.textContent || ''`);
      const open = async () => { await js(`document.querySelector('.pill.model').click()`); await wait(() => js(`!!document.querySelector('#model-menu .mm-item')`), 30000); };
      const item = (t) => js(`[...document.querySelectorAll('#model-menu .mm-item')].find(x => x.textContent === ${JSON.stringify(t)}).click()`);
      const effort = (t) => js(`[...document.querySelectorAll('#model-menu .mm-effort')].find(x => x.textContent === ${JSON.stringify(t)}).click()`);
      const shot = async (n) => fs.writeFileSync(path.join(out, n), (await win.webContents.capturePage()).toPNG());
      win.setSize(1300, 800); win.showInactive();
      if (process.env.CODEX_HOME) {
        const s = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'codex', name: 'models-codex' }).then(s => { sessions.set(s.id, s); activate(s.id); return s; })`);
        await wait(async () => sessions.get(s.id).stats?.model && /^›/.test(await js(`tuiScreen('${s.id}').prompt`)), 40000);
        R.codexStart = await pill();
        await open(); R.codexMenu = await js(`document.querySelector('#model-menu').innerText`); await shot('models-codex.png');
        await item('GPT-6.2-Sol'); await wait(async () => /6\.2-Sol/.test(await pill()), 12000); R.codexModel = await pill();
        await open(); await effort('low'); await wait(async () => /low/.test(await pill()), 12000); R.codexEffort = await pill();
        R.codexStatusLine = (await js(`tuiScreen('${s.id}').status`)).trim().slice(0, 60);
        await js(`orch.write('${s.id}', 'draft')`); await wait(() => js(`tuiScreen('${s.id}').prompt === '›draft'`), 5000);
        await open(); await item('GPT-6.3-Astra'); await wait(() => js(`tuiScreen('${s.id}').prompt.includes('/model')`), 3000);
        await wait(() => js(`tuiScreen('${s.id}').prompt === '›draft'`), 8000);
        // typing while Orch tries to switch: nothing of it may be lost or deleted
        await open(); await item('GPT-6.3-Astra'); await js(`(() => { for (const c of 'XYZ') terms.get('${s.id}').term.input(c); })()`);
        await wait(() => js(`tuiScreen('${s.id}').prompt === '›draftXYZ'`), 10000); R.codexTypedMeanwhile = await js(`tuiScreen('${s.id}').prompt`);
        await js(`orch.write('${s.id}', String.fromCharCode(127).repeat(3))`); await wait(() => js(`tuiScreen('${s.id}').prompt === '›draft'`), 5000);
        R.codexDraftKept = await js(`tuiScreen('${s.id}').prompt`); R.codexAfterDraft = await pill();
        ptys.get(s.id)?.kill();
      }
      if (process.env.ORCH_SMOKE_MODELS_AGY) {      // the signed-in Antigravity: there and back (it may save the model as its default)
        const file = path.join(require('os').homedir(), '.gemini', 'antigravity-cli', 'settings.json'), saved = fs.readFileSync(file, 'utf8');
        const cfg = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).model; } catch (e) { return String(e); } };
        const s = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'agy', name: 'models-agy' }).then(s => { sessions.set(s.id, s); activate(s.id); return s; })`);
        const A = R.agyReal = { default: cfg() };
        try {
        await wait(async () => sessions.get(s.id).stats?.model && (await js(`tuiScreen('${s.id}').prompt`)).startsWith('>'), 40000);
        A.start = await pill(); const { model: label, effort: eff } = sessions.get(s.id).stats;
        await wait(() => js(`(limits?.items || []).some(x => x.key.startsWith('agy_'))`), 20000); A.limits = await js(`document.querySelector('#limits').title`);
        await open(); await shot('models-agy-real.png'); await item('Gemini Helium'); await wait(async () => /Helium/.test(await pill()), 12000); A.model = await pill();
        await open(); await effort('low'); await wait(async () => /low/.test(await pill()), 12000); A.effort = await pill(); A.defaultAfter = cfg();
        A.statusLine = (await js(`tuiScreen('${s.id}').status`)).trim().replace(/\s+/g, ' ');
        await open(); await item(label); await wait(async () => (await pill()).startsWith(label), 12000);
        if (eff && sessions.get(s.id).stats.effort !== eff) { await open(); await effort(eff); await wait(async () => (await pill()) === A.start, 12000); }
        A.back = await pill(); A.status = sessions.get(s.id).status; A.everPrompted = !!sessions.get(s.id).everPrompted; A.claimed = sessions.get(s.id).sessionId;
        await shot('models-agy-real-end.png');
        } finally {                                   // whatever happened: the user's own default model is put back
          ptys.get(s.id)?.kill(); await wait(() => !ptys.has(s.id), 5000);
          const now = JSON.parse(fs.readFileSync(file, 'utf8')), old = JSON.parse(saved);
          if (now.model !== old.model) { now.model = old.model; fs.writeFileSync(file, JSON.stringify(now) === JSON.stringify(old) ? saved : JSON.stringify(now, null, 2)); }
          A.defaultBack = cfg();
        }
      }
      const sent = []; let typed = '';
      const draw = (body) => win.webContents.send('pty:data', 'fakeagy', '\x1b[2J\x1b[H' + body.join('\r\n'));
      const rule = '─'.repeat(60), box = (p, st) => draw(['', rule, '> ' + p, rule, '? for shortcuts      auto · ' + st]);
      sessions.set('fakeagy', { id: 'fakeagy', name: 'fakeagy', cwd: ROOT, kind: 'agy', createdAt: Date.now(), updatedAt: Date.now(), status: 'idle', running: true, stats: { model: 'Gemini Neon', modelId: 'gemini-4-neon', effort: 'high', ctx: null, cost: null, branch: '' } });
      ptys.set('fakeagy', { resize() {}, kill() {}, write: (d) => { sent.push(d); if (d === '\r') { typed = ''; box('', 'Gemini Helium · low'); } else if (/^\//.test(d)) { typed = d; box(typed, 'Gemini Neon · high'); } } });
      await js(`orch.list().then(l => { const s = l.find(x => x.id === 'fakeagy'); sessions.set(s.id, s); renderList(); activate(s.id); limits = { items: [{ key: 'agy_3p-5h', pct: 1, label: 'Antigravity Claude/GPT 5 h' }, { key: 'agy_gemini-5h', pct: 2, label: 'Antigravity 5 h' }, { key: 'agy_gemini-weekly', pct: 4, label: 'Antigravity 7 d' }] }; renderLimits(); })`);
      R.agyLimits = await js(`document.querySelector('#limits').textContent`); R.agyLimitsAll = await js(`document.querySelector('#limits').title`);
      draw(['Select login method:', '> 1. Continue', '  2. Other']); await sleep(300);      // a dialog: nothing may be typed into it
      await open(); R.agyMenu = await js(`document.querySelector('#model-menu').innerText`); await shot('models-agy.png');
      await item('Gemini Carbon'); await sleep(500); R.agyDialogSent = sent.slice();
      box('', 'Gemini Neon · high'); await sleep(300);
      await open(); await js(`switchTuiModel('fakeagy', { id: 'gemini-helium', label: 'Gemini Helium' }, { effort: 'low', id: 'gemini-helium-low' })`);
      await wait(async () => /Helium/.test(await pill()), 3000);
      R.agySent = sent.slice(); R.agyModel = await pill(); R.agyStatus = sessions.get('fakeagy').status; R.agyEverPrompted = !!sessions.get('fakeagy').everPrompted;
      sessions.get('fakeagy').stats = {}; await js(`(() => { sessions.get('fakeagy').stats = {}; renderTopbar(); })()`); R.agyUnknownModel = await pill();
      ptys.delete('fakeagy'); sessions.delete('fakeagy');
      throw new Error('models done');
    }
    if (process.env.ORCH_SMOKE_WORKTREE) {  // git worktree per session (in a throw-away repository)
      const R = res.worktree = {};
      const { execFileSync } = require('child_process');
      const repo = path.join(out, 'wt-repo'), g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' }).trim();
      for (const s of [...sessions.values()]) if (s.cwd.startsWith(repo)) await js(`orch.remove(${JSON.stringify(s.id)})`);   // left over from an earlier run
      fs.rmSync(repo, { recursive: true, force: true }); fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
      g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
      const mk = (o) => js(`orch.create(${JSON.stringify(o)}).then(s => { sessions.set(s.id, s); renderList(); return s; }, e => ({ error: e.message }))`);
      R.main = await mk({ cwd: repo, kind: 'shell', name: 'wt-main' });
      R.a = await mk({ cwd: path.join(repo, 'src'), kind: 'shell', name: 'feature A', worktree: { branch: '' } });
      R.b = await mk({ cwd: repo, kind: 'shell', worktree: { branch: 'fix/login bug' } });
      R.existing = await mk({ cwd: repo, kind: 'shell', name: 'again', worktree: { branch: 'main' } });     // main is checked out => error
      R.notRepo = await mk({ cwd: path.dirname(out), kind: 'shell', worktree: { branch: 'x' } });
      R.status = g('status', '--porcelain'); R.exclude = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n').filter(l => l.includes('worktrees'));
      R.list = g('worktree', 'list'); R.branches = g('branch', '--list');
      await sleep(1500);
      R.badges = await js(`[...document.querySelectorAll('#list .item .wt')].map(e => e.textContent + ' | ' + e.title)`);
      win.setSize(1300, 800); win.showInactive(); await sleep(800);
      await js(`openModal()`); await sleep(600); await js(`(() => { const c = document.querySelector('#f-wt'); c.checked = true; c.dispatchEvent(new Event('change')); })()`);
      await sleep(500);
      fs.writeFileSync(path.join(out, 'worktree-dialog.png'), (await win.webContents.capturePage()).toPNG());
      await js(`closeModal(); document.querySelector('#list').scrollTop = 1e6`); await sleep(400);
      fs.writeFileSync(path.join(out, 'worktree-sidebar.png'), (await win.webContents.capturePage()).toPNG());
      const invoke = (ch, ...a) => js(`orch.${ch}(${a.map(x => JSON.stringify(x)).join(',')})`);
      // dirty worktree: is kept (and the session stays); clean one: deleted, branch kept
      fs.writeFileSync(path.join(R.b.worktree.path, 'new.txt'), 'x');
      for (const id of [R.a.id, R.b.id]) { const p = ptys.get(id); if (p) p.kill(); }
      await sleep(1000);
      R.removeDirty = await invoke('remove', R.b.id); R.dirtyStillThere = fs.existsSync(R.b.worktree.path);
      R.removeClean = await invoke('remove', R.a.id); R.cleanGone = !fs.existsSync(R.a.worktree.path);
      R.branchesAfter = g('branch', '--list'); R.listAfter = g('worktree', 'list');
      R.sessionsLeft = [...sessions.values()].map(s => s.name);
      throw new Error('worktree done');
    }
    if (process.env.ORCH_SMOKE_LANG) {      // language: English by default, switch to Czech and back (without starting agents)
      const R = res.lang = {};
      win.setSize(1300, 800); win.showInactive(); await sleep(800);
      const texts = () => js(`({ side: document.querySelector('#sidebar').innerText.slice(0, 400), empty: document.querySelector('#empty h1').textContent, newTitle: document.querySelector('#btn-new').title, settings: document.querySelector('#settings').innerText.slice(0, 900), modal: document.querySelector('#modal').innerText.slice(0, 300), filter: document.querySelector('#f-filter').placeholder })`);
      await js(`openSettings(true)`);
      for (let i = 0; i < 90 && !(await js(`!!stStatus`)); i++) await sleep(500);
      R.en = await texts();
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'lang-en.png'), (await win.webContents.capturePage()).toPNG());
      await js(`(() => { const s = document.querySelector('#st-lang'); s.value = 'cs'; s.dispatchEvent(new Event('change')); })()`); await sleep(1200);
      R.cs = await texts(); R.cfg = await js(`orch.config()`);
      fs.writeFileSync(path.join(out, 'lang-cs.png'), (await win.webContents.capturePage()).toPNG());
      await js(`(() => { const s = document.querySelector('#st-lang'); s.value = 'en'; s.dispatchEvent(new Event('change')); })()`); await sleep(800);
      R.back = await texts();
      throw new Error('lang done');
    }
    if (process.env.ORCH_SMOKE_SHOT_ONLY) {
      res.sidebarText = await js(`document.querySelector('#list').innerText`);
      win.setSize(1300, 800); win.showInactive(); await sleep(1500);
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'screenshot.png'), (await win.webContents.capturePage()).toPNG());
      throw new Error('shot-only done');
    }

    console.log('[smoke] 1)'); // 1) cmd session
    const shellId = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'shell', name: 'test-shell' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
    await sleep(2500);
    ptys.get(shellId).write("for /f %i in ('set /a 6*7') do @echo ORCH_OK_%i\r");
    await sleep(1500);
    ptys.get(shellId).write('echo příliš žluťoučký & cd\r'); await sleep(800);
    const shBuf = await bufferOf(shellId);
    res.cmd = { diakritika: /^příliš žluťoučký/m.test(shBuf), slozka: shBuf.split(/\r?\n/).some((l) => l.trim() === ROOT), verze: (shBuf.match(/Microsoft Windows \[[^\]]+\]/) || [null])[0] };
    res.shellOutputOk = (await bufferOf(shellId)).includes('ORCH_OK_42');

    console.log('[smoke] 2)'); // 2) paste event: image => path to PNG, text => text
    const paste = (kind) => js(`(() => {
      const ta = terms.get(${JSON.stringify(shellId)}).el.querySelector('textarea');
      const dt = new DataTransfer();
      if (${JSON.stringify(kind)} === 'image') {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC'), c => c.charCodeAt(0));
        dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
      } else dt.setData('text/plain', 'echo PASTE_TEXT_OK');
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    })()`);
    await paste('image');
    await sleep(800);
    let buf = await bufferOf(shellId);
    const m = buf.match(/([^\s>]*paste-[\w-]+\.png)/);
    res.imagePastePath = m ? m[1] : null;
    res.imagePasteFileExists = !!(m && fs.existsSync(m[1].replace(/"/g, '')));
    ptys.get(shellId).write('\x03'); await sleep(500);  // discard the line
    await paste('text'); await sleep(300);
    ptys.get(shellId).write('\r'); await sleep(1200);
    res.textPasteOk = (await bufferOf(shellId)).split('\n').some((l) => l.trim() === 'PASTE_TEXT_OK');

    console.log('[smoke] 3)'); // 3) Claude session – wait for the SessionStart hook (sets transcriptPath)
    const cId = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'claude', name: 'test-claude' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
    const t0 = Date.now();
    while (Date.now() - t0 < 30000 && !sessions.get(cId).transcriptPath) await sleep(300);
    const cs = sessions.get(cId);
    res.claudeHookOk = !!cs.transcriptPath;
    res.claudeStatus = cs.status;
    res.claudeSessionId = cs.sessionId;
    await sleep(2500);
    res.claudeScreen = (await bufferOf(cId)).split('\n').filter((l) => l.trim()).slice(0, 25).join('\n');
    res.sidebarText = await js(`document.querySelector('#list').innerText`);
    res.claudeStats = sessions.get(cId).stats || null;
    // switch the model via the menu in the top bar
    // WARNING: /model in Claude Code overwrites the default model in ~/.claude/settings.json => only on request
    if (process.env.ORCH_SMOKE_MODEL) await js(`switchModel(sessions.get(${JSON.stringify(cId)}), 'claude-sonnet-5-5')`);
    const t1 = Date.now();
    while (process.env.ORCH_SMOKE_MODEL && Date.now() - t1 < 15000 && !/sonnet/i.test(sessions.get(cId).stats?.model || '')) await sleep(300);
    res.modelAfterSwitch = sessions.get(cId).stats?.model;
    await js(`openModelMenu(document.querySelector('.pill.model'), sessions.get(${JSON.stringify(cId)}))`);
    res.modelMenu = await js(`document.querySelector('#model-menu') ? document.querySelector('#model-menu').innerText : null`);
    res.geometry = await js(`(() => { const t = terms.get(activeId); const inner = t.el.querySelector('.term-inner');
      const screen = t.el.querySelector('.xterm-screen'); const vp = t.el.querySelector('.xterm-viewport, .xterm-scrollable-element');
      const sb = t.el.querySelector('.xterm-scrollable-element > .scrollbar.vertical, .xterm-viewport');
      const ir = inner.getBoundingClientRect(), sr = screen.getBoundingClientRect(), br = sb ? sb.getBoundingClientRect() : null;
      return { cols: t.term.cols, innerRight: Math.round(ir.right), screenRight: Math.round(sr.right), scrollbarLeft: br ? Math.round(br.left) : null, scrollbarW: br ? Math.round(br.width) : null }; })()`);
    res.topbar = await js(`document.querySelector('#topbar').innerText`);

    if (process.env.ORCH_SMOKE_SSH) {
      console.log('[smoke] 4) ssh');
      const host = process.env.ORCH_SMOKE_SSH;
      res.sshDirs = await js(`orch.sshDirs(${JSON.stringify(host)}).then(r => r.ok ? r.dirs.length + ' dirs, first: ' + r.dirs.slice(0,3).join(', ') : 'ERR ' + r.error)`);
      const sId = await js(`orch.create({ cwd: '~', kind: 'ssh', host: ${JSON.stringify(host)}, name: 'test-ssh' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
      const t2 = Date.now();
      let trusted = false;
      while (Date.now() - t2 < 40000 && !(sessions.get(sId).transcriptPath || sessions.get(sId).stats)) {
        await sleep(500);
        if (!trusted && /Yes, I trust this folder/.test(await bufferOf(sId))) {
          trusted = true; ptys.get(sId).write('\x1b[B'); await sleep(300); ptys.get(sId).write('\r');
        }
      }
      res.sshTrustAnswered = trusted;
      const ss = sessions.get(sId);
      res.sshHookOk = !!ss.transcriptPath; res.sshStats = ss.stats || null; res.sshStatus = ss.status;
      await sleep(2000);
      res.sshScreen = (await bufferOf(sId)).split('\n').filter((l) => l.trim()).slice(0, 30).join('\n');
      const png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC';
      res.sshUpload = await js(`orch.saveImage(Uint8Array.from(atob('${png}'), c => c.charCodeAt(0)), 'image/png', ${JSON.stringify(sId)})`);
      res.sidebarText = await js(`document.querySelector('#list').innerText`);
      res.topbar = await js(`document.querySelector('#topbar').innerText`);
    }
    // markdown and formula preview over a synthetic transcript (real conversations are not read)
    const tf = path.join(app.getPath('userData'), 'preview-test.jsonl');
    const B = String.fromCharCode(92);
    const mdText = ['## Kvadratická rovnice', 'Pro $ax^2+bx+c=0$ platí **vzorec**:', '', '$$', 'x_{1,2} = ' + B + 'frac{-b ' + B + 'pm ' + B + 'sqrt{b^2-4ac}}{2a}', '$$', '',
      'Závorky: ' + B + '(e^{i' + B + 'pi}+1=0' + B + ') a', '', B + '[', B + 'int_0^' + B + 'infty e^{-x^2}' + B + ',dx = ' + B + 'frac{' + B + 'sqrt{' + B + 'pi}}{2}', B + ']', '',
      'Cena je $5 a pak $10.', '', '| a | b |', '|---|---|', '| 1 | `$x$` |', '', '```python', "print('$$ kód $$')", '```', '',
      '<img src=x onerror="window.__xss=1"><script>window.__xss=1</scr' + 'ipt> [zlý](javascript:window.__xss=1) [web](https://example.com)',
      '$$' + B + 'href{javascript:window.__xss=1}{klik}$$'].join('\n');
    fs.writeFileSync(tf, [{ type: 'user', message: { content: 'Vzorec pro kořeny?' } }, { type: 'user', isMeta: true, message: { content: 'SKRYTO' } },
      { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'SKRYTO' }, { type: 'text', text: mdText }] } }].map((x) => JSON.stringify(x)).join('\n') + '\n{"useknuty');
    sessions.get(cId).transcriptPath = tf;
    await js(`(() => { activate(${JSON.stringify(cId)}); if (!preview.isOpen()) preview.toggle(); renderTopbar(); return preview.load(true); })()`);
    await sleep(800);
    res.preview = await js(`(() => { const b = document.querySelector('#pv-body'); return { katex: b.querySelectorAll('.katex').length, display: b.querySelectorAll('.katex-display').length,
      errors: b.querySelectorAll('.katex-error').length, table: b.querySelectorAll('table').length, h2: b.querySelectorAll('h2').length, code: (b.querySelector('pre code')||{}).textContent,
      img: b.querySelectorAll('img').length, script: b.querySelectorAll('script').length, hrefs: [...b.querySelectorAll('a')].map(a => a.getAttribute('href')), hidden: b.textContent.includes('SKRYTO'),
      money: b.textContent.includes('Cena je $5 a pak $10.'), fontOk: document.fonts.check('16px KaTeX_Main'), xss: !!window.__xss, cols: terms.get(activeId).term.cols }; })()`);
    fs.appendFileSync(tf, '\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'ZIVA_AKTUALIZACE' }] } }) + '\n');
    await sleep(2500);
    res.previewLive = await js(`document.querySelector('#pv-body').textContent.includes('ZIVA_AKTUALIZACE')`);
    await js(`document.querySelector('#pv-body').scrollTop = 0`);
    if (process.env.ORCH_SMOKE_SSHREAD) {   // reading a transcript over SSH (read-only)
      sessions.set('sshread', { id: 'sshread', kind: 'ssh', host: process.env.ORCH_SMOKE_SSHREAD, transcriptPath: '/nonexistent/orch test.jsonl' });
      res.sshReadMissing = await js(`orch.transcript('sshread', 0)`);
      sessions.delete('sshread');
    }

    win.setSize(1300, 800);
    win.showInactive();
    await sleep(1200);
    // synchronized scrolling: real Claude resumes a synthetic conversation (--resume does not call the API)
    if (process.env.ORCH_SMOKE_SYNC) {
      const os = require('os'), crypto = require('crypto');
      const sid = crypto.randomUUID(), cwd = ROOT;
      const jf = path.join(os.homedir(), '.claude', 'projects', PROJ, sid + '.jsonl');
      const base = (extra, parent) => ({ parentUuid: parent, isSidechain: false, userType: 'external', cwd, sessionId: sid, version: '2.1.330', gitBranch: 'master', uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), ...extra });
      const lines = []; let parent = null;
      const add = (o) => { const x = base(o, parent); parent = x.uuid; lines.push(JSON.stringify(x)); };
      const words = ['jablko', 'kotva', 'mlha', 'strom', 'vlak', 'hora', 'okno', 'papir', 'reka', 'zvon'];
      const para = (q, i) => `Odstavec ${q}x${i} **${words[i % 10]}** popisuje ` + Array.from({ length: 30 }, (_, k) => words[(i * 7 + k * (q + 2)) % 10] + q + i + k).join(' ') + '.';
      for (let q = 1; q <= 3; q++) {
        add({ type: 'user', message: { role: 'user', content: `Testovaci otazka cislo ${q}` } });
        const body = []; for (let i = 0; i < 14; i++) { body.push(para(q, i)); if (i % 4 === 1) body.push('$$' + B + 'frac{a_' + i + '}{b_' + q + '} = ' + B + 'sum_{k=1}^{n} k^2$$'); }
        add({ type: 'assistant', message: { id: 'msg_' + crypto.randomBytes(8).toString('hex'), type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: body.join('\n\n') }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
      }
      fs.writeFileSync(jf, lines.join('\n') + '\n');
      try {
        const id = 'synctest';
        sessions.set(id, { id, name: 'sync', cwd, kind: 'claude', sessionId: sid, transcriptPath: jf, createdAt: Date.now(), status: 'stopped', running: false, stats: null });
        await js(`(async () => { closeModelMenu(); const s = (await orch.list()).find(x => x.id === 'synctest'); sessions.set(s.id, s); activate(s.id); await new Promise(r => setTimeout(r, 400)); orch.start(s.id); })()`);
        await sleep(9000);
        const T = `terms.get('synctest').term`;
        const R = { buffer: await js(`${T}.buffer.active.type`), mouse: await js(`${T}.modes.mouseTrackingMode`), lines: await js(`${T}.buffer.active.length`), rows: await js(`${T}.rows`), steps: [] };
        const measure = () => js(`(() => { const t = ${T}, b = t.buffer.active; const tags = []; for (let r = 0; r < t.rows; r++) { const m = b.getLine(b.viewportY + r)?.translateToString(true).match(/Odstavec (\\d+x\\d+)/); if (m) tags.push({ k: m[1], y: r / t.rows }); }
          const pb = document.querySelector('#pv-body'), br = pb.getBoundingClientRect(); const vis = []; for (const e of pb.querySelectorAll('.pv-b')) { const m = e.textContent.match(/^Odstavec (\\d+x\\d+)/), q = e.getBoundingClientRect(); if (m && q.bottom > br.top && q.top < br.bottom) vis.push({ k: m[1], y: (q.top - br.top) / br.height }); }
          const both = tags.map(a => ({ a, v: vis.find(v => v.k === a.k) })).filter(x => x.v); return { term: tags.map(x => x.k), pv: vis.map(x => x.k), spolecne: both.length, minOdchylka: both.length ? Math.round(100 * Math.min(...both.map(x => Math.abs(x.a.y - x.v.y)))) + '%' : null }; })()`);
        R.steps.push(await measure());
        for (const d of [-25, -40, -60, 70]) {
          if (R.buffer === 'normal') await js(`${T}.scrollLines(${d})`);
          else await js(`(() => { const el = terms.get('synctest').el.querySelector('.xterm-screen'), q = el.getBoundingClientRect(); for (let i = 0; i < ${Math.abs(d)} / 4; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: ${d < 0 ? -120 : 120}, bubbles: true, cancelable: true, clientX: q.left + 50, clientY: q.top + 100 })); })()`);
          await sleep(1200); R.steps.push(await measure());
        }
        // a manual preview scroll must not snap back until the terminal moves
        await js(`document.querySelector('#pv-body').scrollTop = 0`); await sleep(1500);
        R.rucniPosunZustal = await js(`document.querySelector('#pv-body').scrollTop === 0`);
        res.sync = R;
      } catch (e) { res.sync = { error: String(e) }; }
      finally { const p = ptys.get('synctest'); if (p) p.kill(); await sleep(1500); fs.rmSync(jf, { force: true }); res.syncCleaned = !fs.existsSync(jf); }
    }
    // real agents (haiku): two in the background
    if (process.env.ORCH_SMOKE_AGENTS) {
      const log = res.agentLog = []; const t3 = Date.now(); let lastSig = '';
      const snap = () => { const s = sessions.get(cId); const a = [...(s.agents?.values() || [])].map(x => `${x.type}/${x.desc}/${x.tool}`); const sig = s.status + JSON.stringify(a); if (sig !== lastSig) { lastSig = sig; log.push(`${((Date.now() - t3) / 1000).toFixed(0)}s ${s.status} [${a.join(' ; ')}]`); } return a.length; };
      await js(`(() => { if (preview.isOpen()) preview.toggle(); activate(${JSON.stringify(cId)}); })()`);
      ptys.get(cId).write('In one message launch exactly two general-purpose agents with run_in_background true and model haiku, descriptions "Prvni testovaci agent" and "Druhy testovaci agent". Each must run the Bash command: sleep 25 and then reply OK. Do nothing else; after launching just say started, and when both finish say done.');
      await sleep(600); ptys.get(cId).write('\r');
      let max = 0, shot = false;
      while (Date.now() - t3 < 150000) {
        const n = snap(); max = Math.max(max, n);
        if (n === 2 && !shot) {
          shot = true; await sleep(2500);
          await js(`document.querySelector('.item.active .agent').click()`); await sleep(2000);
          const view = () => js(`({ open: preview.isOpen(), state: document.querySelector('#pv-state').textContent, sel: document.querySelector('#pv-view').selectedOptions[0].textContent, options: [...document.querySelector('#pv-view').options].map(o => o.textContent), prompt: !!document.querySelector('#pv-body .pv-user'), tools: [...document.querySelectorAll('#pv-body .pv-tool summary')].map(x => x.innerText), outs: document.querySelectorAll('#pv-body .pv-tool pre.out').length, note: document.querySelector('.pv-note')?.textContent || null, focus: preview.agent() })`);
          res.agentView = await view();
          res._view = view;
          res.agentsActive = await js(`document.querySelector('.item.active').innerText`);
          fs.writeFileSync(path.join(out, 'agents.png'), (await win.webContents.capturePage()).toPNG());
          await js(`activate(${JSON.stringify(shellId)})`); await sleep(400);
          res.agentsInactive = await js(`document.querySelector('.item[data-id="${cId}"]').innerText`);
          await js(`activate(${JSON.stringify(cId)})`);
          await js(`preview.showAgent(${JSON.stringify(cId)}, ${JSON.stringify([...sessions.get(cId).agents.keys()][0] || '')})`);
        }
        if (max && n === 0 && sessions.get(cId).status === 'done') break;
        await sleep(250);
      }
      res.agentsMax = max;
      await sleep(1500);
      const view2 = res._view; delete res._view;
      if (view2) {
        res.agentViewDone = await view2();
        await js(`document.querySelectorAll('#pv-body details').forEach(d => d.open = true)`);
        await js(`closeModelMenu()`); await sleep(300);
        fs.writeFileSync(path.join(out, 'agentview.png'), (await win.webContents.capturePage()).toPNG());
        await js(`(() => { const v = document.querySelector('#pv-view'); v.value = ''; v.dispatchEvent(new Event('change')); })()`); await sleep(800);
        res.agentViewBack = await js(`document.querySelector('#pv-body').innerText.slice(0, 80)`);
        res.badAgentId = await js(`orch.transcript(${JSON.stringify(cId)}, 0, '../../../x')`);
      }
      await js(`(() => { if (!preview.isOpen()) preview.toggle(); })()`);
    }
    // foreign agent (codex | antigravity) as a subagent: Claude (haiku) launches it via ext-agent.js; the Bash permission is approved only for a read-only ext-agent.js call
    if (process.env.ORCH_SMOKE_CODEX) {
      const AG = process.env.ORCH_SMOKE_CODEX === 'antigravity' ? 'antigravity' : 'codex';
      const log = res.codexLog = []; const t3 = Date.now(); let lastSig = '';
      const snap = () => { const s = sessions.get(cId); const a = [...(s.agents?.values() || [])].map(x => `${x.type}/${x.desc}/${x.tool}`); const sig = s.status + JSON.stringify(a); if (sig !== lastSig) { lastSig = sig; log.push(`${((Date.now() - t3) / 1000).toFixed(0)}s ${s.status} [${a.join(' ; ')}]`); } return [...(s.agents?.values() || [])].filter(x => x.type === AG).length; };
      await js(`(() => { if (preview.isOpen()) preview.toggle(); activate(${JSON.stringify(cId)}); })()`);
      ptys.get(cId).write(`Launch the ${AG} agent in the background (run_in_background true). Task for it, read-only: list the file names in the src directory, then run Start-Sleep 20, then answer with the count. When it finishes, tell me how many files there are.`);
      await sleep(600); ptys.get(cId).write('\r');
      let max = 0, shot = false, approved = 0;
      const screen = () => js(`(() => { const t = terms.get(${JSON.stringify(cId)}).term, b = t.buffer.active, out = []; for (let i = Math.max(0, b.length - 40); i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) || ''); return out.join(String.fromCharCode(10)); })()`);
      while (Date.now() - t3 < 240000) {
        const n = snap(); max = Math.max(max, n);
        const scr = await screen();
        if (/Do you want to proceed\?/.test(scr) && approved < 3) {
          const ok = /ext-agent\.js/.test(scr) && /read-only/.test(scr);
          log.push(`povolení: ${ok ? 'ano' : 'NE (jiný příkaz)'}`);
          if (!ok) { res.codexPermissionScreen = scr.slice(-1500); ptys.get(cId).write('\x1b'); break; }
          ptys.get(cId).write('\r'); approved++; await sleep(1500);
        }
        if (n >= 1 && !shot) {
          shot = true; await sleep(3000);
          res.codexSidebar = await js(`document.querySelector('.item.active').innerText`);
          await js(`document.querySelector('.item.active .agent.ext')?.click()`); await sleep(2500);
          res.codexView = await js(`({ open: preview.isOpen(), state: document.querySelector('#pv-state').textContent, sel: document.querySelector('#pv-view').selectedOptions[0]?.textContent, options: [...document.querySelector('#pv-view').options].map(o => o.textContent), body: document.querySelector('#pv-body').innerText.slice(0, 600) })`);
          fs.writeFileSync(path.join(out, 'codex-running.png'), (await win.webContents.capturePage()).toPNG());
        }
        if (max && n === 0 && sessions.get(cId).status === 'done') break;
        await sleep(500);
      }
      res.codexMax = max;
      await sleep(2500);
      res.codexRuns = sessions.get(cId).extRuns;
      res.codexViewDone = await js(`({ state: document.querySelector('#pv-state').textContent, options: [...document.querySelector('#pv-view').options].map(o => o.textContent), body: document.querySelector('#pv-body').innerText.slice(0, 1500) })`);
      await js(`document.querySelectorAll('#pv-body details').forEach(d => d.open = true)`); await sleep(300);
      fs.writeFileSync(path.join(out, 'codex-done.png'), (await win.webContents.capturePage()).toPNG());
      res.codexScreenEnd = (await screen()).split('\n').filter(x => x.trim()).slice(-14).join('\n');
    }
    // settings: CLI status, choice of the main agent
    if (process.env.ORCH_SMOKE_SETTINGS) {
      win.showInactive(); await js(`openSettings(true)`);
      for (let i = 0; i < 90 && !(await js(`!!stStatus`)); i++) await sleep(500);
      await sleep(300);
      res.settings = { rows: await js(`[...document.querySelectorAll('.st-row')].map(r => r.innerText.split(String.fromCharCode(10)).filter(Boolean).join(' | '))`), status: await js(`stStatus`) };
      fs.writeFileSync(path.join(out, 'settings.png'), (await win.webContents.capturePage()).toPNG());
      await js(`document.querySelectorAll('input[name=st-main]')[1].click()`); await sleep(400);
      res.settings.afterMain = await js(`orch.config()`);
      await js(`(async () => { await openModal(); })()`); await sleep(500);
      res.settings.modalKind = await js(`currentKind()`);
      await js(`closeModal()`); await js(`orch.setConfig({ main: 'claude', sub: { claude: true, codex: true, agy: true } })`);
      await js(`document.querySelector('#settings').hidden = true`);
    }
    // Codex / Antigravity as the main agent: status, transcript, Preview, Claude subagent via the bridge (relay)
    if (process.env.ORCH_SMOKE_MAINS) {
      const kind = process.env.ORCH_SMOKE_MAINS;
      const R = res.mains = { kind, log: [] }; const t0 = Date.now(); let last = '';
      const mId = await js(`orch.create({ cwd: ${ROOTJ}, kind: '${kind}', name: 'test-${kind}' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
      const snap = () => { const s = sessions.get(mId); const a = [...(s.agents?.values() || [])].map(x => `${x.type}/${x.desc}/${x.tool}`); const sig = `${s.status} ${s.sessionId ? 'id' : '-'} ${s.stats?.model || ''} [${a.join(';')}] ${s.message || ''}`; if (sig !== last) { last = sig; R.log.push(((Date.now() - t0) / 1000).toFixed(0) + 's ' + sig); } return s; };
      const screen = () => js(`(() => { const t = terms.get(${JSON.stringify(mId)}).term, b = t.buffer.active, o = []; for (let i = Math.max(0, b.length - 30); i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o.join(String.fromCharCode(10)); })()`);
      const waitFor = async (fn, ms) => { const e = Date.now() + ms; while (Date.now() < e) { const s = snap(); if (fn(s)) return true; await sleep(400); } return false; };
      await sleep(kind === 'agy' ? 9000 : 8000); snap();
      if (kind === 'agy') { ptys.get(mId).write('\x1b'); await sleep(800); }
      const say = async (t) => { await js(`orch.write(${JSON.stringify(mId)}, ${JSON.stringify(t)})`); await sleep(1500); await js(`orch.write(${JSON.stringify(mId)}, String.fromCharCode(13))`); };   // via IPC like the keyboard
      await say('Reply with just: OK');
      R.firstRun = await waitFor((s) => s.status === 'running', 20000);
      R.firstDone = await waitFor((s) => s.status === 'done', 120000);
      await waitFor((s) => !!s.sessionId, 20000);
      await sleep(3500); snap();
      R.session = (({ sessionId, transcriptPath, lastPrompt, stats }) => ({ sessionId, transcriptPath, lastPrompt, stats }))(sessions.get(mId));
      await js(`(() => { if (!preview.isOpen()) preview.toggle(); })()`); await sleep(2500);
      R.preview = await js(`document.querySelector('#pv-body').innerText.slice(0, 400)`);
      R.limits = await js(`document.querySelector('#limits').innerText`);
      fs.writeFileSync(path.join(out, `main-${kind}.png`), (await win.webContents.capturePage()).toPNG());
      if (process.env.ORCH_SMOKE_MAINS_SUB) {
        await say('Use the claude subagent for this, read-only: list the file names in the src directory and give the count. Then tell me the count.');
        let shot = false; const e = Date.now() + 300000;
        while (Date.now() < e) {
          const s = snap(); const n = [...(s.agents?.values() || [])].filter(x => x.type === 'claude').length;
          if (n && !shot) { shot = true; await sleep(2000); fs.writeFileSync(path.join(out, `main-${kind}-sub.png`), (await win.webContents.capturePage()).toPNG()); R.subSidebar = await js(`document.querySelector('.item.active').innerText`); }
          if (shot && !n && s.status === 'done') break;
          await sleep(500);
        }
        R.extRuns = sessions.get(mId).extRuns;
        R.agentsList = await js(`orch.agentsList(${JSON.stringify(mId)})`);
        const run = (sessions.get(mId).extRuns || [])[0];
        if (run) R.subTranscript = await js(`orch.transcript(${JSON.stringify(mId)}, 0, ${JSON.stringify(run.id)}).then(r => ({ ok: r.ok, n: r.items && r.items.length, err: r.error, last: r.items && r.items.slice(-1)[0] }))`);
      }
      R.screenEnd = (await screen()).split('\n').filter(x => x.trim()).slice(-16).join('\n');
      ptys.get(mId)?.kill();
    }
    // messages between sessions in the same folder: alfa calls beta (both Claude, haiku)
    if (process.env.ORCH_SMOKE_PEERS) {
      const R = res.peers = { log: [] }; const t0 = Date.now(); let last = '';
      await js(`orch.setConfig({ main: 'claude', sub: { claude: true, codex: true, agy: true }, peers: true })`);
      const mk = (name) => js(`orch.create({ cwd: ${ROOTJ}, kind: 'claude', name: '${name}' }).then(s => { sessions.set(s.id, s); return s.id; })`);
      const aId = await mk('alfa-test'), bId = await mk('beta-test');
      await js(`activate(${JSON.stringify(aId)})`);
      const snap = () => { const a = sessions.get(aId), b = sessions.get(bId); const ag = [...(a.agents?.values() || [])].map(x => `${x.type}/${x.desc}/${x.tool}`); const sig = `A:${a.status} [${ag.join(';')}] B:${b.status} ${b.lastPrompt ? '„' + b.lastPrompt.slice(0, 50) + '“' : ''}`; if (sig !== last) { last = sig; R.log.push(((Date.now() - t0) / 1000).toFixed(0) + 's ' + sig); } return { a, b }; };
      for (let i = 0; i < 60 && !(snap().a.status === 'idle' && snap().b.status === 'idle'); i++) await sleep(500);
      await js(`orch.write(${JSON.stringify(aId)}, 'Zavolej agenta beta-test (peer) a zeptej se ho: kolik je 17 krát 3? Ať odpoví jen číslem. Pak mi napiš, co odpověděl.')`); await sleep(1200);
      await js(`orch.write(${JSON.stringify(aId)}, String.fromCharCode(13))`);
      let shot = false; const end = Date.now() + 300000;
      while (Date.now() < end) {
        const { a } = snap(); const n = [...(a.agents?.values() || [])].filter(x => x.type === 'peer').length;
        if (n && !shot && (a.extRuns || []).some(r => r.engine === 'peer')) { shot = true; await sleep(4000); fs.writeFileSync(path.join(out, 'peers.png'), (await win.webContents.capturePage()).toPNG()); R.sidebar = await js(`document.querySelector('.item.active').innerText`); }
        if ((a.extRuns || []).some(r => r.engine === 'peer' && r.ended) && a.status === 'done') break;
        await sleep(500);
      }
      R.runs = sessions.get(aId).extRuns;
      const scr = (id) => js(`(() => { const t = terms.get(${JSON.stringify(id)}).term, b = t.buffer.active, o = []; for (let i = Math.max(0, b.length - 40); i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o.filter(x => x.trim()).slice(-14).join(String.fromCharCode(10)); })()`);
      R.screenA = await scr(aId); R.screenB = await scr(bId);
      R.list = await js(`orch.agentsList(${JSON.stringify(aId)})`);
      for (const id of [aId, bId]) ptys.get(id)?.kill();
      await js(`orch.setConfig({ main: 'claude', sub: { claude: true, codex: true, agy: true }, peers: false })`);
    }
    // messages over HTTP (the SSH session path: curl through the tunnel) – called directly, the target is a local Claude (haiku)
    if (process.env.ORCH_SMOKE_PEERHTTP) {
      const R = res.peerHttp = {};
      await js(`orch.setConfig({ main: 'claude', sub: { claude: true, codex: true, agy: true }, peers: true })`);
      const mk = (name) => js(`orch.create({ cwd: ${ROOTJ}, kind: 'claude', name: '${name}' }).then(s => { sessions.set(s.id, s); return s.id; })`);
      const aId = await mk('gama-test'), bId = await mk('delta-test');
      for (let i = 0; i < 60 && !(sessions.get(aId).status === 'idle' && sessions.get(bId).status === 'idle'); i++) await sleep(500);
      const h = { 'x-orch-token': token, 'x-orch-tab': aId };
      R.names = [sessions.get(aId).name, sessions.get(bId).name];
      R.bad = (await fetch(`http://127.0.0.1:${port()}/peer/list`, { headers: { 'x-orch-tab': aId } })).status;
      R.list = await (await fetch(`http://127.0.0.1:${port()}/peer/list`, { headers: h })).text();
      const t0 = Date.now();
      R.ask = await (await fetch(`http://127.0.0.1:${port()}/peer/ask`, { method: 'POST', headers: h, body: 'to: ' + sessions.get(bId).name + '\nKolik je 6 krát 7? Odpověz jen číslem.' })).text();
      R.ms = Date.now() - t0;
      R.unknown = await (await fetch(`http://127.0.0.1:${port()}/peer/ask`, { method: 'POST', headers: h, body: 'to: neexistuje\nahoj' })).text();
      if (process.env.ORCH_SMOKE_PEERCANCEL) {   // stop: aborted connection => the target session is interrupted, a queued one is not delivered
        const C = R.cancel = { log: [] }; const tc = Date.now();
        const st = () => { const b = sessions.get(bId); return `${((Date.now() - tc) / 1000).toFixed(0)}s B:${b.status}`; };
        const ac = new AbortController();
        const long = fetch(`http://127.0.0.1:${port()}/peer/ask`, { method: 'POST', headers: h, body: 'to: ' + sessions.get(bId).name + '\nUse the Bash tool to run exactly: sleep 45 -- in the foreground, NOT in background, with timeout 60000. Only after it finishes reply DONE.', signal: ac.signal }).catch(e => 'aborted');
        const ac2 = new AbortController();
        await sleep(300);
        const queued = fetch(`http://127.0.0.1:${port()}/peer/ask`, { method: 'POST', headers: h, body: 'to: ' + sessions.get(bId).name + '\nReply with just: SECOND', signal: ac2.signal }).catch(e => 'aborted');
        for (let i = 0; i < 40 && sessions.get(bId).status !== 'running'; i++) await sleep(500);
        for (let i = 0; i < 40 && !(sessions.get(bId).status === 'running' && Date.now() - tc > 8000); i++) await sleep(500);
        C.log.push('před zrušením ' + st());
        ac2.abort(); await sleep(500); ac.abort();          // the second (queued) and the first (running)
        for (let i = 0; i < 30 && sessions.get(bId).status === 'running'; i++) await sleep(500);
        C.stoppedWithinS = ((Date.now() - tc) / 1000).toFixed(0);
        C.log.push('po zrušení ' + st());
        await sleep(3000);
        C.runs = (sessions.get(aId).extRuns || []).slice(-2).map(r => ({ desc: r.desc, ended: r.ended, ok: r.ok }));
        await js(`activate(${JSON.stringify(bId)})`); await sleep(1500); fs.writeFileSync(path.join(out, "cancel-target.png"), (await win.webContents.capturePage()).toPNG());
        C.screenB = await js(`(() => { const t = terms.get(${JSON.stringify(bId)}).term, b = t.buffer.active, o = []; for (let i = b.baseY; i < b.baseY + t.rows; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o.filter(x => x.trim()).slice(-10).join(String.fromCharCode(10)); })()`);
        C.secondDelivered = C.screenB.includes('SECOND');
      }
      // command for an SSH session: the "peer" agent is in the remote claude's arguments
      const fake = { id: 'sshX', kind: 'ssh', host: 'lynx', cwd: '~/x', name: 'x' };
      const cmd = sshCommand(fake, true);
      const remote = cmd.args[cmd.args.length - 1];
      R.sshHasPeer = remote.includes('--agents') && remote.includes('peer/ask') && remote.includes('x-orch-tab: sshX');
      R.sshAgentsArg = (remote.match(/--agents '([^']|'\\'')*'/) || [''])[0].length;
      for (const id of [aId, bId]) ptys.get(id)?.kill();
      await js(`orch.setConfig({ main: 'claude', sub: { claude: true, codex: true, agy: true }, peers: false })`);
    }
    // how to clear the half-typed input in Claude (after an interrupt the message comes back there)
    if (process.env.ORCH_SMOKE_CLEAR) {
      const R = res.clear = {};
      const id = await js(`orch.create({ cwd: ${ROOTJ}, kind: 'claude', name: 'clear-test' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
      for (let i = 0; i < 60 && sessions.get(id).status !== 'idle'; i++) await sleep(500);
      await sleep(1500);
      const scr = () => js(`(() => { const t = terms.get(${JSON.stringify(id)}).term, b = t.buffer.active, o = []; for (let i = 0; i < b.length; i++) o.push(b.getLine(i)?.translateToString(true) || ''); return o.filter(x => x.trim()).slice(-8).join(' / '); })()`);
      const w = (d) => ptys.get(id).write(d);
      const paste = async () => { w('\x1b[200~[orch peer-x] Zpráva od agenta\rdruhý řádek zprávy\rtřetí řádek\x1b[201~'); await sleep(1200); };
      for (const [name, keys] of [['ctrlU', ['\x15', '\x15', '\x15', '\x15']], ['escEsc', ['\x1b', '\x1b']], ['ctrlC', ['\x03']]]) {
        await paste(); R[name + '_before'] = await scr();
        for (const k of keys) { w(k); await sleep(400); }
        await sleep(1200); R[name + '_after'] = await scr();
        w('\x1b'); await sleep(800);                                  // close a menu if any
        R[name + '_closed'] = await scr();
        for (let i = 0; i < 6; i++) { w('\x15'); await sleep(150); }  // clean up before the next attempt
        await sleep(600);
      }
      R.alive = !!ptys.get(id);
      ptys.get(id)?.kill();
    }
    // folders and drag-and-drop: real mouse events via the debugger interface
    if (process.env.ORCH_SMOKE_FOLDERS) {
      const R = res.folders = {};
      win.showInactive(); await sleep(500);
      const mk = (n) => js(`orch.create({ cwd: ${ROOTJ}, kind: 'shell', name: '${n}' }).then(s => { sessions.set(s.id, s); renderList(); return s.id; })`);
      const A = await mk('sA'), Bx = await mk('sB'), C = await mk('sC');
      await sleep(500);
      const dump = () => js(`(() => [...document.querySelectorAll('#list > *')].map(e => e.classList.contains('grp') ? e.querySelector('.grp-name').textContent + (e.classList.contains('collapsed') ? '-' : '') + '[' + [...e.querySelectorAll('.item .name')].map(x => x.textContent).join(',') + ']' : e.querySelector('.name').textContent).join(' ').replace('test-', ''))()`);
      const dbg = win.webContents.debugger; dbg.attach('1.3');
      const cmd = (m, p) => dbg.sendCommand(m, p);
      await cmd('Input.setInterceptDrags', { enabled: true });
      let dragData = null; dbg.on('message', (_e, m, p) => { if (m === 'Input.dragIntercepted') dragData = p.data; });
      const pt = (sel, fy) => js(`(() => { const e = ${sel}; e.scrollIntoView({ block: 'nearest' }); const q = e.getBoundingClientRect(); return { x: Math.round(q.left + 60), y: Math.round(q.top + q.height * ${fy}) }; })()`);
      const item = (id) => `document.querySelector('.item[data-id="${id}"]')`;
      const grp = (n) => `[...document.querySelectorAll('.grp')].find(g => g.querySelector('.grp-name').textContent === '${n}').querySelector('.grp-head')`;
      const mouse = (type, p, x = {}) => cmd('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...x });
      const drag = async (from, to, fy) => {
        dragData = null; const a = await pt(from, 0.5); const b0 = await pt(to, fy);
        await mouse('mousePressed', a); await mouse('mouseMoved', { x: a.x + 4, y: a.y + 4 }); await mouse('mouseMoved', { x: a.x + 12, y: a.y + 12 });
        for (let i = 0; i < 20 && !dragData; i++) await sleep(50);
        if (!dragData) { await mouse('mouseReleased', a); return 'drag nezačal'; }
        await js(`renderList()`);   // a re-render during the drag must not break anything
        for (const t of ['dragEnter', 'dragOver', 'dragOver', 'drop']) await cmd('Input.dispatchDragEvent', { type: t, x: b0.x, y: b0.y, data: dragData });
        await mouse('mouseReleased', b0); await sleep(250); return dump();
      };
      const type = async (t) => { await cmd('Input.insertText', { text: t }); await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await sleep(250); };
      R.start = await dump();
      R.cPredA = await drag(item(C), item(A), 0.2);
      await js(`document.querySelector('#btn-group').click()`); await sleep(200); await type('Prace');
      await js(`document.querySelector('#btn-group').click()`); await sleep(200); await type('Jine');
      R.slozky = await dump();
      R.aDoPrace = await drag(item(A), grp('Prace'), 0.5);
      R.bZaA = await drag(item(Bx), item(A), 0.85);
      R.bPredA = await drag(item(Bx), item(A), 0.15);
      R.praceNadJine = await drag(grp('Prace'), grp('Jine'), 0.1);
      R.bVen = await drag(item(Bx), item(C), 0.85);
      R.slozkaDoSlozky = await drag(grp('Jine'), item(A), 0.5);
      const g = await pt(grp('Prace'), 0.5); await mouse('mousePressed', g); await mouse('mouseReleased', g); await sleep(250);
      R.sbaleno = await dump(); R.ctrlTab = await js(`ordered().map(s => s.name).join(',')`);
      R.doSbalene = await drag(item(C), grp('Prace'), 0.5);
      await js(`activate('${A}')`); await sleep(200); R.poAktivaci = await dump();
      await js(`(() => { window.__ck = []; document.querySelector('#list').addEventListener('click', (e) => window.__ck.push([e.target.className, Math.round(e.timeStamp), !!e.target.closest('.item')]), true); })()`);
      const d = await pt(item(A), 0.2); for (const n of [1, 2]) { await mouse('mousePressed', d, { clickCount: n }); await mouse('mouseReleased', d, { clickCount: n }); } await sleep(250);
      R.dvojklik = await js(`!!document.querySelector('.item .name input')`); await sleep(400);
      R.kliky = JSON.stringify(await js(`window.__ck`));
      R.dvojklikDrzi = await js(`!!document.querySelector('.item .name input') && document.activeElement === document.querySelector('.item .name input')`); if (R.dvojklikDrzi) { await type('sA-novy'); await sleep(200); }
      R.poPrejmenovani = await dump(); await sleep(600);
      const gh = await pt(grp('Jine'), 0.5); for (const n of [1, 2]) { await mouse('mousePressed', gh, { clickCount: n }); await mouse('mouseReleased', gh, { clickCount: n }); } await sleep(300);
      R.dvojklikSlozka = await js(`!!document.querySelector('.grp-name input')`); if (R.dvojklikSlozka) await type('Archiv');
      R.poPrejmSlozky = await dump();
      R.ulozeno = JSON.stringify(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'layout.json'), 'utf8')).map(n => n.group ? [n.name, n.collapsed, n.items.length] : 's'));
      R.predReload = await dump();
      fs.writeFileSync(path.join(out, 'folders.png'), (await win.webContents.capturePage()).toPNG());
      const before = await js(`JSON.stringify(sidebar.state())`);
      await js(`sidebar.load()`); R.poNacteni = (await js(`JSON.stringify(sidebar.state())`)) === before;
      await js(`(${grp('Prace')}).querySelector('[data-act=delete]').click()`); await sleep(250);
      R.poSmazaniSlozky = await dump(); R.pocetSession = await js(`sessions.size + '/' + document.querySelectorAll('#list .item').length`);
      R.zaseknuto = await js(`sidebar.dragging()`);
      dbg.detach();
    }
    // automatic resume on switching
    if (process.env.ORCH_SMOKE_AUTOSTART) {
      const R = res.auto = {};
      for (const id of ['au1', 'au2', 'au3']) {
        sessions.set(id, { id, name: id, cwd: ROOT, kind: 'shell', createdAt: Date.now(), status: 'stopped', running: false });
        await js(`orch.list().then(l => { const s = l.find(x => x.id === '${id}'); sessions.set(s.id, s); renderList(); })`);
      }
      const run = () => ['au1', 'au2', 'au3'].filter((x) => ptys.has(x)).join(',') || '-';
      await js(`(() => { activate('au1'); activate('au2'); activate('au3'); })()`); await sleep(1200);
      R.rychlePrepnuti = run();                                   // expected: au3
      ptys.get('au3').kill(); await sleep(1500); R.poUkonceni = run();   // expected: -
      await js(`activate('au3')`); await sleep(1000); R.klikNaAktivni = run();   // expected: -
      await js(`activate('au1')`); await sleep(1000); R.prepnuti = run();        // expected: au1
      await js(`orch.remove('au1')`); await sleep(1500); R.poOdebrani = run();   // expected: -
      // real Claude: resumes the conversation just by switching (--resume does not call the API)
      const os = require('os'), crypto = require('crypto'), sid = crypto.randomUUID(), cwd = ROOT;
      const jf = path.join(os.homedir(), '.claude', 'projects', PROJ, sid + '.jsonl');
      const u = crypto.randomUUID(), base = { isSidechain: false, userType: 'external', cwd, sessionId: sid, version: '2.1.330', gitBranch: 'master', timestamp: new Date().toISOString() };
      fs.writeFileSync(jf, [{ ...base, parentUuid: null, uuid: u, type: 'user', message: { role: 'user', content: 'Testovaci otazka' } },
        { ...base, parentUuid: u, uuid: crypto.randomUUID(), type: 'assistant', message: { id: 'msg_' + crypto.randomBytes(8).toString('hex'), type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'OBNOVENA_ODPOVED' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
      try {
        sessions.set('auC', { id: 'auC', name: 'auC', cwd, kind: 'claude', sessionId: sid, transcriptPath: jf, createdAt: Date.now(), status: 'stopped', running: false });
        await js(`orch.list().then(l => { const s = l.find(x => x.id === 'auC'); sessions.set(s.id, s); renderList(); activate('auC'); })`);
        await sleep(8000);
        R.claudeObnoven = (await bufferOf('auC')).includes('OBNOVENA_ODPOVED'); R.claudeId = sessions.get('auC').sessionId === sid;
      } finally { const p = ptys.get('auC'); if (p) p.kill(); await sleep(1500); fs.rmSync(jf, { force: true }); R.uklizeno = !fs.existsSync(jf); }
    }
    // plain terminal over SSH (only pwd and echo on the server)
    if (process.env.ORCH_SMOKE_SSHSHELL) {
      const host = process.env.ORCH_SMOKE_SSHSHELL, R = res.sshshell = {};
      await js(`(async () => { await openModal(); const r = document.querySelector('input[name=kind][value=sshshell]'); r.checked = true; document.querySelector('#f-host').value = '${host}'; await onKindChange(); })()`);
      R.okno = await js(`({ host: !document.querySelector('#f-sshrow').hidden, slozek: document.querySelectorAll('#f-list .opt').length, typy: [...document.querySelectorAll('.kind label')].map(l => l.textContent.trim()), pretekani: document.querySelector('.dialog').scrollWidth > document.querySelector('.dialog').clientWidth })`);
      fs.writeFileSync(path.join(out, 'modal.png'), (await win.webContents.capturePage()).toPNG());
      await js(`(() => { document.querySelector('#f-filter').value = '/tmp'; filterFolders(); return createFromModal(); })()`);
      const s1 = [...sessions.values()].pop(); R.kind = s1.kind; R.name = s1.name;
      await sleep(5000); ptys.get(s1.id)?.write('echo "T:$(pwd):$((6*7)):$TERM"\r'); await sleep(2000);
      R.vystup = ((await bufferOf(s1.id)).match(/T:\/\S*:42:\S+/) || [null])[0];
      R.sidebar = await js(`document.querySelector('.item.active').innerText`);
      R.resize = await (async () => { ptys.get(s1.id)?.write('stty size\r'); await sleep(1500); const d = await js(`(() => { const t = terms.get(activeId).term; return t.rows + ' ' + t.cols; })()`); return (await bufferOf(s1.id)).includes(d) ? 'sedí ' + d : 'nesedí ' + d; })();
      ptys.get(s1.id)?.write('exit\r'); await sleep(2000); R.poExit = s1.status;
      const bad = await js(`orch.create({ cwd: '~/neexistuje xyz', kind: 'sshshell', host: '${host}' }).then(s => { sessions.set(s.id, s); activate(s.id); return s.id; })`);
      await sleep(5000); ptys.get(bad)?.write('echo "H:$([ "$(pwd)" = "$HOME" ] && echo ano)"\r'); await sleep(2000);
      R.spatnaSlozkaDomu = /^H:ano/m.test(await bufferOf(bad)); ptys.get(bad)?.kill();
    }
    // click on the model: local and SSH session, idle and during frequent re-renders (fake PTY, nothing is started)
    if (process.env.ORCH_SMOKE_CLICK) {
      const R = res.click = {};
      win.showInactive(); await sleep(400);
      const sent = {}, dbg = win.webContents.debugger; dbg.attach('1.3');
      for (const [id, kind] of [['ckL', 'claude'], ['ckS', 'ssh']]) {
        sent[id] = [];
        sessions.set(id, { id, name: id, cwd: '~', host: kind === 'ssh' ? 'x' : undefined, kind, createdAt: Date.now(), status: 'running', running: true, stats: { model: 'Opus 5.5', ctx: 5, cost: 1, branch: '' } });
        ptys.set(id, { write: (d) => sent[id].push(d), resize() {}, kill() {} });
        await js(`orch.list().then(l => { const s = l.find(x => x.id === '${id}'); sessions.set(s.id, s); renderList(); })`);
      }
      const click = async (sel) => {
        const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const q = e.getBoundingClientRect(); return { x: q.left + q.width / 2, y: q.top + q.height / 2 }; })()`);
        if (!p) return false;
        const m = (type, b) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', buttons: b, clickCount: 1 });
        await m('mousePressed', 1); await sleep(120); await m('mouseReleased', 0); await sleep(200); return true;
      };
      for (const id of ['ckL', 'ckS']) for (const storm of [false, true]) {
        await js(`(() => { closeModelMenu(); activate('${id}'); })()`); await sleep(400);
        const timer = storm ? setInterval(() => { const s = sessions.get(id); s.updatedAt = Date.now(); win.webContents.send('session:update', { ...s, agents: [] }); }, 25) : null;
        await js(`(() => { window.__ev = []; if (!window.__evOn) { window.__evOn = 1; for (const t of ['mousedown','mouseup','click']) window.addEventListener(t, e => window.__ev.push(t + ':' + (e.target.className || e.target.id || e.target.tagName) + ':' + !!document.querySelector('#model-menu')), true); } })()`);
        await click('.pill.model');
        if (storm) R[id + '-ud'] = await js(`window.__ev.join(' ')`);
        R[id + (storm ? '-prekreslovani' : '-klid')] = await js(`!!document.querySelector('#model-menu')`);
        if (storm) { await js(`closeModelMenu()`); const other = id === 'ckL' ? 'ckS' : 'ckL'; await click(`.item[data-id="${other}"]`); R[id + '-klikSidebar'] = await js(`activeId`) === other; await click('.pill.pv-btn'); const o1 = await js(`preview.isOpen()`); await click('.pill.pv-btn'); R[id + '-nahled'] = o1 !== (await js(`preview.isOpen()`)); }
        clearInterval(timer); await sleep(200);
      }
      await js(`(() => { closeModelMenu(); activate('ckS'); })()`); await sleep(300); await click('.pill.model');
      if (await js(`!!document.querySelector('#model-menu')`)) { await js(`[...document.querySelectorAll('.mm-item')].find(x => x.textContent.startsWith('Sonnet')).click()`); await sleep(600); }
      R.poslanoSSH = sent.ckS; R.vRoli = await js(`!!document.querySelector('#model-menu')`);
      dbg.detach(); ptys.delete('ckL'); ptys.delete('ckS'); sessions.delete('ckL'); sessions.delete('ckS');
    }
    if (process.env.ORCH_SMOKE_SCROLL) {     // scrollbar, selection and copying (the system clipboard is not changed: writes are intercepted in the test)
      const R = res.scroll = {}; win.setSize(1300, 800); win.showInactive();
      await js(`(() => { if (preview.isOpen()) preview.toggle(); closeModelMenu(); activate('${cId}'); })()`); await sleep(600);
      R.claude = await js(`(() => { const t = terms.get('${cId}').term; return { buffer: t.buffer.active.type, mys: t.modes.mouseTrackingMode }; })()`);
      await js(`activate('${shellId}')`); await sleep(400);
      await js(`new Promise(r => terms.get('${shellId}').term.write(Array.from({length: 300}, (_, i) => 'radek ' + i).join(String.fromCharCode(13, 10)), r))`); await sleep(3000);
      R.bar = await js(`(() => { const t = terms.get('${shellId}'), bar = t.el.querySelector('.scrollbar.vertical'), sl = bar && bar.querySelector('.slider'); const c = (e) => { if (!e) return null; const q = e.getBoundingClientRect(), k = getComputedStyle(e); return { cls: e.className, x: Math.round(q.left), w: Math.round(q.width), h: Math.round(q.height), bg: k.backgroundColor, op: k.opacity }; }; return { len: t.term.buffer.active.length, rows: t.term.rows, bar: c(bar), slider: c(sl), win: innerWidth }; })()`);
      fs.writeFileSync(path.join(out, 'scroll.png'), (await win.webContents.capturePage()).toPNG());
      await js(`(() => { window.__copied = []; const f = (t) => { window.__copied.push(t); return Promise.resolve(true); }; try { navigator.clipboard.writeText = f; } catch {} window.__copyHook = f; })()`);
      R.zachyceno = await js(`navigator.clipboard.writeText('x').then(() => window.__copied.length)`); await js(`window.__copied = []`);
      R.opravneni = await js(`navigator.permissions.query({ name: 'clipboard-write' }).then(p => p.state, e => 'ERR ' + e.message)`); R.secure = await js(`isSecureContext`);
      const dbg = win.webContents.debugger; dbg.attach('1.3');
      const m = (type, x, y, buttons, mod = 0) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, modifiers: mod });
      const key = async (k, code, vk, mod) => { for (const type of ['rawKeyDown', 'keyUp']) await dbg.sendCommand('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers: mod }); };
      const select = async (mod = 0) => {
        const q = await js(`(() => { const r = terms.get(activeId).el.querySelector('.xterm-screen').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
        await m('mousePressed', q.x + 3, q.y + 60, 1, mod); for (let i = 1; i <= 5; i++) await m('mouseMoved', q.x + 3 + i * 12, q.y + 60, 1, mod); await m('mouseReleased', q.x + 63, q.y + 60, 0, mod); await sleep(250);
        return js(`terms.get(activeId).term.getSelection()`);
      };
      const storm = setInterval(() => { const s = sessions.get(shellId); win.webContents.send('session:update', { id: s.id, name: s.name, cwd: s.cwd, kind: s.kind, createdAt: s.createdAt, status: s.status, running: true, updatedAt: Date.now(), agents: [] }); }, 25);
      R.vyber = await select(); await key('c', 'KeyC', 67, 2); await sleep(300); R.ctrlC = await js(`window.__copied.splice(0)`); R.vyberPoKopii = await js(`terms.get(activeId).term.hasSelection()`);
      await js(`new Promise(r => terms.get('${shellId}').term.write(String.fromCharCode(27) + '[?1002h' + String.fromCharCode(27) + '[?1006h', r))`);
      R.rezimMysi = { mys: await js(`terms.get(activeId).term.modes.mouseTrackingMode`), vyber: await select(), vyberShift: await select(8) };
      await key('c', 'KeyC', 67, 2); await sleep(300); R.rezimMysi.ctrlC = await js(`window.__copied.splice(0)`);
      await js(`new Promise(r => terms.get('${shellId}').term.write(String.fromCharCode(27) + ']52;c;' + btoa(unescape(encodeURIComponent('žluťoučký OSC'))) + String.fromCharCode(7), r))`); await sleep(400);
      R.osc52 = await js(`window.__copied.splice(0)`);
      await js(`new Promise(r => terms.get('${cId}').term.write(String.fromCharCode(27) + ']52;c;' + btoa('z pozadi') + String.fromCharCode(7) + String.fromCharCode(27) + ']52;c;?' + String.fromCharCode(7), r))`); await sleep(400);
      R.osc52zPozadi = await js(`window.__copied.splice(0)`);
      clearInterval(storm); dbg.detach();
    }
    if (process.env.ORCH_SMOKE_BADGE) {      // the SSH >_ badge must not wrap even in the narrowest sidebar
      win.showInactive(); const R = res.badge = [];
      for (const [id, name] of [['bdA', 'lynx:tmp'], ['bdB', 'velmi dlouhý název vzdáleného terminálu']]) {
        sessions.set(id, { id, name, cwd: '~', host: 'x', kind: 'sshshell', createdAt: Date.now() - 300000, status: 'running', running: true });
        await js(`orch.list().then(l => { const s = l.find(x => x.id === '${id}'); sessions.set(s.id, s); renderList(); })`);
      }
      for (const w of [300, 200]) {
        await js(`document.documentElement.style.setProperty('--sidebar-w', '${w}px')`); await sleep(300);
        R.push([w, ...await js(`['bdA', 'bdB'].map(id => { const e = document.querySelector('.item[data-id="' + id + '"]'), h = (q) => Math.round(e.querySelector(q).getBoundingClientRect().height), row = e.querySelector('.row1'); return { stitek: h('.kind-shell'), radek: h('.row1'), nazev: Math.round(e.querySelector('.name').getBoundingClientRect().width), preteka: row.scrollWidth > row.clientWidth }; })`)]);
        fs.writeFileSync(path.join(out, 'badge' + w + '.png'), (await win.webContents.capturePage({ x: 0, y: 0, width: 310, height: 420 })).toPNG());
      }
      await js(`document.documentElement.style.removeProperty('--sidebar-w')`); sessions.delete('bdA'); sessions.delete('bdB');
    }
    if (process.env.ORCH_SMOKE_RECENT) {     // recent folders: local and remote must not mix
      const R = res.recent = {};
      const add = async (id, o) => { sessions.set(id, { id, name: id, createdAt: Date.now(), status: 'stopped', running: false, ...o }); await js(`orch.list().then(l => { const s = l.find(x => x.id === '${id}'); sessions.set(s.id, s); renderList(); })`); };
      await add('rcA', { kind: 'ssh', host: 'serverA', cwd: '~/projektA' }); await add('rcB', { kind: 'sshshell', host: 'serverB', cwd: '/srv/projektB' }); await add('rcL', { kind: 'claude', cwd: 'C:\\Projekty\\demo' });
      await js(`(() => { remoteCache.serverA = [{ path: '~' }, { path: '~/projektA' }, { path: '~/jiny' }]; remoteCache.serverB = [{ path: '~' }]; })()`);
      const list = async (kind, host) => js(`(async () => { document.querySelector('input[name=kind][value=${kind}]').checked = true; document.querySelector('#f-host').value = '${host || ''}'; await onKindChange(); return [...document.querySelectorAll('#f-list .opt')].map(o => o.textContent); })()`);
      await js(`openModal()`);
      for (const k of ['claude', 'shell']) { const l = await list(k, 'serverA'); R[k] = { nedavne: l.filter((x) => x.includes('nedávné')), vzdalene: l.filter((x) => /^[~/]/.test(x)).length, celkem: l.length }; }
      R.sshA = await list('ssh', 'serverA'); R.sshShellB = await list('sshshell', 'serverB');
      R.zpetClaude = (await list('claude', 'serverA')).filter((x) => /^[~/]/.test(x)).length;
      await js(`closeModal()`); for (const id of ['rcA', 'rcB', 'rcL']) sessions.delete(id);
    }
    res.previewGeo = await js(`(() => { const t = terms.get(activeId); const r = (q) => document.querySelector(q).getBoundingClientRect(); return { cols: t.term.cols, textRight: Math.round(t.el.querySelector('.xterm-screen').getBoundingClientRect().right), termsRight: Math.round(r('#terms').right), previewLeft: Math.round(r('#preview').left), previewRight: Math.round(r('#preview').right), win: innerWidth }; })()`);
    const img = await win.webContents.capturePage();
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'screenshot.png'), img.toPNG());
  } catch (e) {
    res.error = String(e && e.stack || e);
  } finally {
    if (process.env.ORCH_SMOKE_CLIP) {
      try {
        const items = [];
        for (const it of saved) {
          const rec = {};
          for (const t of it.types) { try { rec[t] = await it.getType(t); } catch { } }
          if (Object.keys(rec).length) items.push(new ClipboardItem(rec));
        }
        if (items.length) await clipboard.write(items);
      } catch (e) { res.clipboardRestoreError = String(e); }
    }
    for (const p of ptys.values()) { try { p.kill(); } catch { } }
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(res, null, 1));
    await sleep(500);
    app.exit(0);
  }
};
