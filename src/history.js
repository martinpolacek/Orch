// Conversation history: every past Claude Code, Codex and Antigravity conversation on this computer,
// searchable by title, folder and prompts, and resumable (or forkable, for Claude) as a new Orch session.
// Sources (read only, nothing is changed):
//   Claude       ~/.claude/projects/<folder>/<session id>.jsonl
//   Codex        ~/.codex/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl   (runs of `codex exec` are skipped)
//   Antigravity  ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl
// The extracted index (titles, prompts) is cached in <userData>/history-index.json and only changed files are re-read.
const fs = require('fs');
const os = require('os');
const path = require('path');

const PROMPTS_MAX = 6000;           // characters of prompts kept per conversation (for search and the detail view)

module.exports = function history({ ipcMain, DATA_DIR, CODEX_SESSIONS, sessions, onOpen }) {
  const CLAUDE_PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const AGY_HOME = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const CACHE = path.join(DATA_DIR, 'history-index.json');
  let cache = new Map();             // file -> { mtime, size, entry | null }
  try { cache = new Map(Object.entries(JSON.parse(fs.readFileSync(CACHE, 'utf8')))); } catch { /* first run */ }

  const lines = (text) => text.split('\n').filter((l) => l.startsWith('{'));
  const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  function entry(agent, sessionId, cwd, title, prompts, started, file, extra = {}) {
    if (!prompts.length) return null;
    const kept = []; let size = 0;
    for (const p of prompts) { if (size > PROMPTS_MAX) break; const x = p.slice(0, 1500); kept.push(x); size += x.length; }
    return { agent, sessionId, cwd: cwd || '', title: clean(title || prompts[0]).slice(0, 140), prompts: kept, count: prompts.length,
      started: started || 0, file, ...extra };
  }

  // ---------------------------------------------------------------- readers
  function readClaude(file, text) {
    let id = path.basename(file, '.jsonl'), cwd = '', branch = '', started = 0, title = '', custom = '', sdk = false;
    const prompts = [];
    for (const l of lines(text)) {
      // cheap pre-filter: most lines are assistant replies and tool results
      if (!l.includes('"type":"user"') && !l.includes('title"')) continue;
      const d = parse(l); if (!d) continue;
      if (d.type === 'ai-title' && d.aiTitle) { title = d.aiTitle; continue; }
      if (d.type === 'custom-title' && d.customTitle) { custom = d.customTitle; continue; }
      if (d.type !== 'user' || d.isMeta || d.isSidechain || !d.message) continue;
      if (!cwd && d.cwd) { cwd = d.cwd; branch = d.gitBranch || ''; started = Date.parse(d.timestamp) || 0; sdk = /^sdk/.test(d.entrypoint || ''); }
      const c = d.message.content;
      const parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')) : [];
      for (const t of parts) { const x = t.trim(); if (x && !x.startsWith('<')) prompts.push(x); }
    }
    if (sdk) return null;            // `claude -p` runs (e.g. Claude as a subagent of Codex) are not conversations to resume
    return entry('claude', id, cwd, custom || title, prompts, started, file, { branch });
  }
  function readCodex(file, text) {
    let meta = null; const prompts = [];
    for (const l of lines(text)) {
      if (!meta && l.includes('"session_meta"')) { const d = parse(l); meta = d && d.payload; if (meta && meta.source === 'exec') return null; continue; }
      if (!l.includes('"UserMessage"')) continue;
      const d = parse(l); const it = d && d.payload && d.payload.item;
      if (!it || it.type !== 'UserMessage') continue;
      const t = (Array.isArray(it.content) ? it.content : []).map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('').trim();
      if (t && !t.startsWith('<')) prompts.push(t);
    }
    if (!meta || !meta.id) return null;
    return entry('codex', meta.id, meta.cwd, '', prompts, Date.parse(meta.timestamp) || 0, file);
  }
  function readAgy(file, text, workspaces) {
    const id = path.basename(path.dirname(path.dirname(path.dirname(file))));
    const prompts = []; let started = 0;
    for (const l of lines(text)) {
      if (!l.includes('"USER_INPUT"')) continue;
      const d = parse(l); if (!d || !/^USER/.test(d.source || '')) continue;
      if (!started) started = Date.parse(d.created_at) || 0;
      const m = String(d.content || '').match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
      const t = (m ? m[1] : String(d.content || '')).trim();
      if (t) prompts.push(t);
    }
    return entry('agy', id, workspaces.get(id) || '', '', prompts, started, file);
  }

  // ---------------------------------------------------------------- files
  async function list(dir) { try { return await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return []; } }
  async function claudeFiles() {
    const out = [];
    for (const p of await list(CLAUDE_PROJECTS)) {
      if (!p.isDirectory()) continue;
      for (const f of await list(path.join(CLAUDE_PROJECTS, p.name))) if (f.isFile() && f.name.endsWith('.jsonl')) out.push(['claude', path.join(CLAUDE_PROJECTS, p.name, f.name)]);
    }
    return out;
  }
  async function codexFiles() {
    const out = [];
    const walk = async (dir, depth) => {
      for (const e of await list(dir)) {
        const f = path.join(dir, e.name);
        if (e.isDirectory() && depth < 3) await walk(f, depth + 1);
        else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(['codex', f]);
      }
    };
    await walk(CODEX_SESSIONS, 0);
    return out;
  }
  async function agyFiles() {
    const out = [];
    for (const e of await list(path.join(AGY_HOME, 'brain'))) {
      if (!e.isDirectory() || !/^[0-9a-f-]{36}$/.test(e.name)) continue;
      out.push(['agy', path.join(AGY_HOME, 'brain', e.name, '.system_generated', 'logs', 'transcript.jsonl')]);
    }
    return out;
  }
  // Antigravity keeps the workspace of a conversation in history.jsonl (prompt history)
  async function agyWorkspaces() {
    const map = new Map();
    try {
      for (const l of lines(await fs.promises.readFile(path.join(AGY_HOME, 'history.jsonl'), 'utf8'))) {
        const d = parse(l); if (d && d.conversationId && d.workspace) map.set(d.conversationId, d.workspace);
      }
    } catch { /* no history */ }
    return map;
  }

  let building = null;
  async function build() {
    const files = [...await claudeFiles(), ...await codexFiles(), ...await agyFiles()];
    const workspaces = await agyWorkspaces();
    const next = new Map(), out = [];
    // conversations that are Orch's own subagent runs are hidden (they appear under their session instead)
    const extThreads = new Set([...sessions.values()].flatMap((s) => (s.extRuns || []).map((r) => r.thread).filter(Boolean)));
    for (const [agent, file] of files) {
      let st; try { st = await fs.promises.stat(file); } catch { continue; }
      const old = cache.get(file);
      let e;
      if (old && old.mtime === st.mtimeMs && old.size === st.size) e = old.entry;
      else {
        let text; try { text = await fs.promises.readFile(file, 'utf8'); } catch { continue; }
        e = agent === 'claude' ? readClaude(file, text) : agent === 'codex' ? readCodex(file, text) : readAgy(file, text, workspaces);
      }
      if (e && agent === 'agy' && !e.cwd && workspaces.get(e.sessionId)) e.cwd = workspaces.get(e.sessionId);
      next.set(file, { mtime: st.mtimeMs, size: st.size, entry: e });
      if (e && !extThreads.has(e.sessionId)) out.push({ ...e, updated: st.mtimeMs });
    }
    cache = next;
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(CACHE + '.tmp', JSON.stringify(Object.fromEntries(cache))); fs.renameSync(CACHE + '.tmp', CACHE); } catch { /* cache only */ }
    // mark conversations that are already open in Orch
    const open = new Map([...sessions.values()].filter((s) => s.sessionId).map((s) => [s.sessionId, s.id]));
    for (const e of out) e.orchId = open.get(e.sessionId) || null;
    return out.sort((a, b) => b.updated - a.updated);
  }

  ipcMain.handle('history:list', async () => {
    if (!building) building = build().finally(() => { building = null; });
    return building;
  });
  ipcMain.handle('history:open', async (_e, e, opts) => onOpen(e, opts || {}));
};
