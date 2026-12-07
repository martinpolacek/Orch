// Git panel: status, diff, commit, push and pull requests for the folder of a session.
// Works for local sessions and for Claude / terminal sessions over SSH (the commands then run on the server).
// Pull requests use the GitHub CLI (`gh`), which must be installed and signed in where the repository is.
const { execFile } = require('child_process');

module.exports = function gitPanel({ ipcMain, sessions, isRemote, sshExec, shq, remoteDir, GH }) {
  const NO_PROMPT = { GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' };   // never wait for a password prompt nobody sees

  // runs git / gh in the session folder; returns { ok, out, err }
  function run(s, tool, args, timeout = 120000) {
    const argv = tool === 'git' ? ['-c', 'safe.directory=*', '-c', 'core.quotepath=false', ...args] : args;
    if (isRemote(s)) {
      const env = Object.entries(NO_PROMPT).map(([k, v]) => `${k}=${v}`).join(' ');
      return sshExec(s.host, `cd ${remoteDir(s.cwd)} && ${env} ${tool} ${argv.map(shq).join(' ')}`, timeout);
    }
    return new Promise((resolve) => execFile(tool === 'gh' ? (GH || 'gh') : 'git', argv,
      { cwd: s.cwd, windowsHide: true, timeout, maxBuffer: 2e7, env: { ...process.env, ...NO_PROMPT } },
      (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || '') || (err ? err.message : '') })));
  }
  const fail = (r) => { throw new Error((r.err || r.out).trim().split('\n').filter(Boolean).slice(-4).join('\n').slice(0, 800) || 'git failed'); };
  const session = (id) => { const s = sessions.get(id); if (!s) throw new Error('Unknown session'); return s; };

  async function status(id) {
    const s = session(id);
    const r = await run(s, 'git', ['status', '--porcelain=v1', '-b']);
    if (!r.ok) return { repo: false, error: (r.err || '').trim().split('\n')[0] };
    const lines = r.out.split('\n').filter(Boolean);
    const head = (lines.shift() || '').replace(/^## /, '');
    let branch = head, upstream = '', ahead = 0, behind = 0;
    const m = head.match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/);
    if (m) {
      branch = m[1].replace(/^No commits yet on /, '').replace(/^HEAD \(no branch\)$/, 'HEAD');
      upstream = m[2] || '';
      ahead = Number(((m[3] || '').match(/ahead (\d+)/) || [])[1] || 0);
      behind = Number(((m[3] || '').match(/behind (\d+)/) || [])[1] || 0);
    }
    const files = lines.slice(0, 500).map((l) => ({ x: l[0], y: l[1], path: l.slice(3).replace(/^"|"$/g, '') }));
    const [remotes, last, gh] = await Promise.all([
      run(s, 'git', ['remote']), run(s, 'git', ['log', '-1', '--format=%s']), run(s, 'gh', ['--version'], 15000)]);
    let pr = null;
    if (gh.ok && upstream) {
      const p = await run(s, 'gh', ['pr', 'view', '--json', 'number,url,state,title'], 30000);
      if (p.ok) try { pr = JSON.parse(p.out); } catch { /* no PR */ }
    }
    return { repo: true, branch, upstream, ahead, behind, files, more: lines.length > 500 ? lines.length - 500 : 0,
      hasRemote: !!remotes.out.trim(), lastSubject: last.out.trim(), gh: gh.ok, pr, remote: isRemote(s) };
  }

  async function diff(id, file, untracked) {
    const s = session(id);
    let r = untracked
      ? await run(s, 'git', ['diff', '--no-color', '--no-index', '--', '/dev/null', file])   // exit code 1 = there are differences
      : await run(s, 'git', ['diff', '--no-color', 'HEAD', '--', file]);
    if (!untracked && !r.ok) r = await run(s, 'git', ['diff', '--no-color', '--cached', '--', file]);   // no commit yet
    const text = r.out || r.err || '';
    return text.length > 300000 ? text.slice(0, 300000) + '\n…' : text;
  }

  async function push(s) {
    const r = await run(s, 'git', ['push', '-u', 'origin', 'HEAD'], 300000);
    if (!r.ok) fail(r);
    return (r.err || r.out).trim().split('\n').slice(-2).join('\n');
  }

  async function commit(id, message, andPush) {
    const s = session(id);
    if (!String(message || '').trim()) throw new Error('Write a commit message first.');
    let r = await run(s, 'git', ['add', '-A']);
    if (!r.ok) fail(r);
    r = await run(s, 'git', ['commit', '-m', String(message).trim()]);
    if (!r.ok) fail(r);
    const summary = r.out.trim().split('\n')[0];
    return andPush ? `${summary}\n${await push(s)}` : summary;
  }

  async function createPr(id, { title, body, base, draft }) {
    const s = session(id);
    const st = await status(id);
    if (!st.gh) throw new Error('GitHub CLI (gh) is not installed' + (st.remote ? ' on the server.' : '.'));
    if (!st.upstream || st.ahead) await push(s);              // the branch must be on GitHub first
    const args = ['pr', 'create', '--title', String(title || st.lastSubject || st.branch), '--body', String(body || '')];
    if (String(base || '').trim()) args.push('--base', String(base).trim());
    if (draft) args.push('--draft');
    const r = await run(s, 'gh', args, 120000);
    if (!r.ok) fail(r);
    const url = (r.out.match(/https:\/\/\S+/g) || []).pop() || '';
    return { url };
  }

  const wrap = (fn) => async (_e, ...a) => {
    try { return { ok: true, value: await fn(...a) }; } catch (e) { return { ok: false, error: e.message }; }
  };
  ipcMain.handle('git:status', wrap(status));
  ipcMain.handle('git:diff', wrap(diff));
  ipcMain.handle('git:commit', wrap(commit));
  ipcMain.handle('git:push', wrap((id) => push(session(id))));
  ipcMain.handle('git:pr', wrap(createPr));
};
