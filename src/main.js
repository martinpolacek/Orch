// orch – main process: window, PTY sessions, hook server, persistence, clipboard, notifications
const { app, BrowserWindow, ipcMain, clipboard, dialog, Notification, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const pty = require('@lydell/node-pty');
const { execFile } = require('child_process');
const I18N = require('./i18n');                // UI texts (English, Czech optional)
const tr = I18N.t;

const SMOKE = process.env.ORCH_SMOKE;   // automated test: separate data, hidden window
if (SMOKE) app.setPath('userData', path.join(os.tmpdir(), 'orch-smoke'));
// development version next to the installed one: own data folder, temp files and app id (they must not share sessions.json)
const PROFILE = !SMOKE && process.env.ORCH_PROFILE;
if (PROFILE) app.setPath('userData', path.resolve(PROFILE));
// default projects folder in the "New session" dialog (C:\Work if it exists, otherwise home)
const WORK_ROOT = process.env.ORCH_WORK_ROOT || (fs.existsSync('C:\\Work') ? 'C:\\Work' : os.homedir());
// in the installed build the code is in app.asar; scripts run externally (node) live in app.asar.unpacked
const unpacked = (p) => p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
const DATA_DIR = app.getPath('userData');
const STORE = path.join(DATA_DIR, 'sessions.json');
const TMP = path.join(os.tmpdir(), SMOKE ? 'orch-smoke-tmp' : PROFILE ? 'orch-' + path.basename(path.resolve(PROFILE)) : 'orch');   // the test must not overwrite hooks.json of the running app
// on Windows TEMP is in 8.3 form => no spaces/diacritics
const PASTES = path.join(TMP, 'pastes');
const HOOKS_FILE = path.join(TMP, 'hooks.json');
const HOOK_JS = unpacked(path.join(__dirname, 'hook.js'));
const TOKEN = crypto.randomBytes(16).toString('hex');
const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd', 'SubagentStart', 'SubagentStop'];
// regular Claude mode: keeps history in the terminal => scrollbar, selection and Preview work (fullscreen manages everything itself)
const TUI = (SMOKE && process.env.ORCH_SMOKE_TUI) || 'default';
const HOOK_MATCHER = { PreToolUse: 'Agent|Task' };   // only agent launches (for the task description)
const hookEntry = (ev, command) => [{ ...(HOOK_MATCHER[ev] ? { matcher: HOOK_MATCHER[ev] } : {}), hooks: [{ type: 'command', command, timeout: 10 }] }];

let win = null;
let hookPort = 0;
let activeId = null;
let lastSize = { cols: 120, rows: 32 };
let limits = null;            // account limits (5h / 7d) – shared by all sessions

/** @type {Map<string, any>} */
const sessions = new Map();   // id -> session (persisted fields + runtime)
const ptys = new Map();       // id -> IPty

// ------------------------------------------------------------------ utility
const IS_WIN = process.platform === 'win32', IS_MAC = process.platform === 'darwin';
// macOS / Linux: an app started from the Dock or a launcher gets a minimal PATH (/usr/bin:/bin…), so claude, codex,
// node etc. installed in ~/.local/bin or Homebrew would not be found. Take PATH from the user's login shell.
if (!IS_WIN) {
  let shellPath = '';
  try {
    const sh = process.env.SHELL || (IS_MAC ? '/bin/zsh' : '/bin/bash');
    const out = require('child_process').execFileSync(sh, ['-ilc', 'printf "__ORCH_PATH__%s__ORCH_PATH__" "$PATH"'],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    shellPath = (out.match(/__ORCH_PATH__(.*?)__ORCH_PATH__/) || [])[1] || '';
  } catch { /* keep the inherited PATH */ }
  const home = os.homedir();
  const dirs = [shellPath, process.env.PATH || '', path.join(home, '.local', 'bin'), path.join(home, '.npm-global', 'bin'),
    path.join(home, '.bun', 'bin'), path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  process.env.PATH = [...new Set(dirs.join(':').split(':').filter(Boolean))].join(':');
}
// (where.exe returns paths in the OEM code page => diacritics in the profile path break; search PATH ourselves)
function which(cmd) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir.replace(/^"|"$/g, ''), cmd);
    try { if (fs.statSync(p).isFile()) return p; } catch { /* next */ }
  }
  return null;
}
const exe = (name) => which(IS_WIN ? name + '.exe' : name);   // a program from PATH (with .exe on Windows)
const CLAUDE = exe('claude') || (IS_WIN && which('claude')) || (IS_WIN ? 'claude.exe' : 'claude');
const NODE = exe('node');
const SSH = exe('ssh') || (IS_WIN ? 'ssh.exe' : 'ssh');
const SCP = exe('scp') || (IS_WIN ? 'scp.exe' : 'scp');
// Third-party agents as Claude subagents (local Claude sessions only): ext-agent.js launches them and reports progress to the hook server
const CODEX = exe('codex') || (IS_WIN && which('codex.cmd'))
  || (IS_WIN ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')].find(p => fs.existsSync(p)) : null) || null;
const AGY = exe('agy') || (IS_WIN ? [path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe')].find(p => fs.existsSync(p)) : null) || null;
const EXT_AGENT = unpacked(path.join(__dirname, 'ext-agent.js')).replace(/\\/g, '/');
const AGENT_LOGS = path.join(DATA_DIR, 'agent-logs');
const CODEX_SESSIONS = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
// engine => Claude agent type (bridge), description for Claude
const ENGINES = {
  claude: { type: 'claude', label: 'Claude', who: 'Anthropic Claude Code coding agent', exe: CLAUDE },
  codex: { type: 'codex', label: 'Codex', who: 'OpenAI Codex (GPT) coding agent', exe: CODEX },
  agy: { type: 'antigravity', label: 'Antigravity', who: 'Google Antigravity (Gemini) coding agent', exe: AGY },
  peer: { type: 'peer', label: 'Chat', who: 'Another Orch session', exe: null },   // message to another session
};
const engineOf = (runId) => String(runId).split('-')[0];
// Claude gets its own "codex" / "antigravity" subagents (Agent tool): they only relay the task via ext-agent.js
function bridgeAgent(engine, { type, label, who }) {
  return {
    description: `${who}. Use it when the user asks for ${label} or a ${label} subagent. ${label} does not see this conversation: `
      + 'give a complete, self-contained task and say whether it may edit files (default) or must stay read-only. '
      + `Its reply ends with a ${label} thread id; to continue that ${label} conversation later, launch the ${type} agent again and include the thread id in the task.`,
    tools: ['Bash'],
    model: 'haiku',
    prompt: `You are only a relay to ${label}. Never do the task yourself and never read, search or edit files.
1. Run exactly one Bash command (set timeout 600000), passing the task you received VERBATIM between the markers:
node "${EXT_AGENT}" --engine ${engine} --desc "<3-6 word summary of the task>" [--sandbox read-only] [--resume <thread id>] <<'AGENT_TASK'
<the task exactly as you received it>
AGENT_TASK
Add --sandbox read-only when the task says read-only, no edits, review, analysis or question. Add --resume <id> when the task names a ${label} thread id to continue.
2. If the output contains AGENT_STILL_RUNNING, run the --wait command it prints (timeout 600000) and repeat until ${label} finishes. Never give up while it is running.
3. Reply with ${label}'s final output verbatim, including the thread id line. Do not summarize or add commentary.`,
  };
}
// subagents for Claude according to settings (enabled + installed)
function extAgentsJson(s) {
  const list = M.subsFor('claude').map(k => [ENGINES[k].type, bridgeAgent(k, ENGINES[k])]);
  if (M.config().peers) list.push(['peer', M.peerAgent('bash', s)]);
  return list.length ? JSON.stringify(Object.fromEntries(list)) : null;
}
const isExtType = (t) => Object.values(ENGINES).some(e => e.type === t);

function quoteIfNeeded(p) { return /\s/.test(p) ? `"${p}"` : p; }

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

const isShell = (s) => s.kind === 'shell' || s.kind === 'sshshell';     // plain terminal (local / remote)
const isRemote = (s) => s.kind === 'ssh' || s.kind === 'sshshell';

function publicSession(s) {
  const { id, name, cwd, kind, host, worktree, sessionId, createdAt, status, running, lastPrompt, message, title, attention, exitCode, updatedAt, stats } = s;
  return { id, name, cwd, kind, host, worktree, sessionId, createdAt, status, running, lastPrompt, message, title, attention, exitCode, updatedAt, stats,
    agents: s.agents ? [...s.agents.values()] : [] };
}
function emit(s) { send('session:update', publicSession(s)); }

// ------------------------------------------------------------------ persistence
function save() {
  const list = [...sessions.values()].map(s => ({
    id: s.id, name: s.name, cwd: s.cwd, kind: s.kind, host: s.host, worktree: s.worktree, sessionId: s.sessionId,
    transcriptPath: s.transcriptPath, everPrompted: s.everPrompted, createdAt: s.createdAt, lastPrompt: s.lastPrompt, title: s.title, stats: s.stats,
    extRuns: s.extRuns,
  }));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STORE + '.tmp', JSON.stringify(list, null, 1), 'utf8');
  fs.renameSync(STORE + '.tmp', STORE);
}
let saveTimer = null;
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 500); }

function load() {
  try {
    for (const s of JSON.parse(fs.readFileSync(STORE, 'utf8'))) {
      sessions.set(s.id, { ...s, status: 'stopped', running: false, message: '', attention: false, updatedAt: s.createdAt });
    }
  } catch { /* first run */ }
}

// ------------------------------------------------------------------ hooks
function writeHooksFile() {
  fs.mkdirSync(TMP, { recursive: true });
  const runner = NODE ? `"${NODE}"` : `"${process.execPath}"`; // no Node in PATH => electron in node mode (env below)
  const hooks = {};
  for (const ev of HOOK_EVENTS) {
    hooks[ev] = hookEntry(ev, `${runner} "${HOOK_JS}" ${ev}`);
  }
  // Claude statusline => data for the GUI (top bar + limits in the sidebar); prints nothing in the terminal
  const statusLine = { type: 'command', command: `${runner} "${HOOK_JS}" StatusLine`, padding: 0 };
  fs.writeFileSync(HOOKS_FILE, JSON.stringify({ hooks, statusLine, tui: TUI }, null, 1), 'utf8');
}

const STATUS_BY_EVENT = {
  SessionStart: 'idle', UserPromptSubmit: 'running', PostToolUse: 'running',
  Notification: 'waiting', Stop: 'done', SessionEnd: 'idle',
};

// git branch with a short cache (statusline updates arrive often)
const branchCache = new Map();
function refreshBranch(s, always) {
  if (isRemote(s)) return;                                         // over SSH the branch comes from Claude's statusline
  if (always && !s.stats) s.stats = {};                            // Codex / Antigravity / terminal: branch for the Git panel
  const c = branchCache.get(s.cwd);
  if (c && Date.now() - c.at < 15000) { if (s.stats && s.stats.branch !== c.branch) { s.stats.branch = c.branch; if (always) emit(s); } return; }
  branchCache.set(s.cwd, { at: Date.now(), branch: c ? c.branch : '' });
  execFile('git', ['-c', 'safe.directory=*', '-C', s.cwd, '--no-optional-locks', 'branch', '--show-current'],
    { windowsHide: true, timeout: 3000 }, (err, out) => {
      const branch = err ? '' : String(out).trim();
      branchCache.set(s.cwd, { at: Date.now(), branch });
      if (s.stats && s.stats.branch !== branch) { s.stats.branch = branch; emit(s); }
    });
}

// ------------------------------------------------------------------ account limits
const limitMap = new Map();   // key -> { key, label?, pct, reset }
function setLimit(key, pct, reset, label) {
  limitMap.set(key, { key, pct, reset: reset || null, ...(label ? { label } : {}) });
}
// a complete fresh set for one agent: windows the account no longer has disappear
function replaceLimits(prefix, items) {
  for (const k of [...limitMap.keys()]) if (k.startsWith(prefix)) limitMap.delete(k);
  for (const i of items) setLimit(i.key, i.pct, i.reset, i.label);
  publishLimits();
}
function publishLimits() {
  const order = (k) => (k === 'five_hour' ? 0 : k === 'seven_day' ? 1 : 2);
  const items = [...limitMap.values()].sort((a, b) => order(a.key) - order(b.key) || a.key.localeCompare(b.key));
  const next = items.length ? { items } : null;
  if (JSON.stringify(next) !== JSON.stringify(limits)) {
    limits = next; send('limits', limits);
    try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(LIMITS_FILE, JSON.stringify(limits || {}), 'utf8'); } catch { }
  }
}
// Claude sends limits only with the first API response => on Orch startup show the last known ones (minus those that have reset since)
const LIMITS_FILE = path.join(DATA_DIR, 'limits.json');
function loadLimits() {
  try {
    for (const it of JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8')).items || []) {
      const r = it.reset ? (typeof it.reset === 'number' && it.reset < 1e12 ? it.reset * 1000 : Date.parse(it.reset)) : 0;
      if (/^(codex_5h|codex_7d|agy_week)$/.test(it?.key)) continue;   // older versions: the window could be mislabelled
      if (it && it.key && !(r && r < Date.now())) limitMap.set(it.key, it);
    }
    publishLimits();
  } catch { /* nothing yet */ }
}

function onStatusLine(s, p) {
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const stats = {
    model: p.model?.display_name || '',
    ctx: num(p.context_window?.used_percentage),
    cost: num(p.cost?.total_cost_usd),
    branch: s.stats?.branch || '',
  };
  // limits from the statusline (five_hour, seven_day …) – merged with data from /api/oauth/usage
  for (const [key, v] of Object.entries(p.rate_limits || {})) {
    const pct = num(v?.used_percentage ?? v?.utilization);
    if (pct !== null) setLimit(key, pct, v?.resets_at || null);
  }
  publishLimits();
  const changed = JSON.stringify(stats) !== JSON.stringify(s.stats);
  s.stats = stats;
  refreshBranch(s);
  if (changed) { emit(s); saveSoon(); }
}

// ------------------------------------------------------------------ agents (session subtasks)
function addAgent(s, id, type, desc) {
  s.agents ||= new Map();
  if (s.agents.has(id)) { if (desc) s.agents.get(id).desc = desc; return; }
  s.agents.set(id, { id, type: type || 'agent', desc: desc || '', tool: '', started: Date.now() });
}
// Claude writes the exact description next to the agent transcript (local only; SSH uses the description from PreToolUse)
function agentMeta(s, id, tries = 4) {
  if (s.kind !== 'claude' || !s.transcriptPath || !/^[\w-]+$/.test(id)) return;
  const file = path.join(s.transcriptPath.replace(/\.jsonl$/i, ''), 'subagents', `agent-${id}.meta.json`);
  fs.readFile(file, 'utf8', (err, txt) => {
    const a = s.agents?.get(id); if (!a) return;
    try {
      const m = JSON.parse(txt);
      if (m.description && m.description !== a.desc) { a.desc = String(m.description).slice(0, 200); emit(s); }
    } catch { if (tries > 1) setTimeout(() => agentMeta(s, id, tries - 1), 500); }
  });
}
function onAgentHook(s, event, p) {
  if (event === 'PreToolUse') {
    const i = p.tool_input || {};
    (s.agentQueue ||= []).push({ type: i.subagent_type || 'general-purpose', desc: String(i.description || '').slice(0, 200) });
    if (s.agentQueue.length > 20) s.agentQueue.shift();
    return;
  }
  if (!p.agent_id) return;
  if (event === 'SubagentStart') {
    const q = s.agentQueue || [], k = q.findIndex(x => x.type === p.agent_type);
    addAgent(s, p.agent_id, p.agent_type, k >= 0 ? q.splice(k, 1)[0].desc : '');
    agentMeta(s, p.agent_id);
  } else if (event === 'SubagentStop') {
    const a = s.agents?.get(p.agent_id);
    if (a?.extRun && a.pid) { const run = (s.extRuns || []).find(r => r.id === a.extRun); if (run && !run.ended) { try { process.kill(a.pid); } catch { } run.ended = true; } }
    if (a?.extRun) cancelPeer(a.extRun, 'the agent was stopped');
    s.agents?.delete(p.agent_id);
  }
  emit(s);
}
// Stop carries the list of background work => reconcile (e.g. agents interrupted with Esc don't send SubagentStop)
function reconcileAgents(s, tasks) {
  if (!Array.isArray(tasks)) return;
  const live = tasks.filter(t => t && t.type === 'subagent' && /^(running|pending)$/.test(t.status));
  const ids = new Set(live.map(t => t.id));
  for (const id of [...(s.agents?.keys() || [])]) if (!ids.has(id) && !RUN_RE.test(id)) {
    const a = s.agents.get(id); if (a?.extRun) cancelPeer(a.extRun, 'the agent was stopped');
    s.agents.delete(id);
  }
  for (const t of live) addAgent(s, t.id, t.agent_type, String(t.description || '').slice(0, 200));
}

function onHook(tabId, event, p) {
  const s = sessions.get(tabId);
  if (!s) return;
  if (event === 'StatusLine') return onStatusLine(s, p);
  if (event.startsWith('Ext')) return onExtEvent(s, event, p);
  if (event === 'PreToolUse' || event === 'SubagentStart' || event === 'SubagentStop') return onAgentHook(s, event, p);
  if (event === 'PostToolUse' && p.agent_id) {           // agent tool: does not change the main session status
    const a = s.agents?.get(p.agent_id);
    if (a && !a.extRun) a.tool = String(p.tool_name || '').slice(0, 60);
    if (s.status === 'waiting') { s.status = 'running'; s.message = ''; s.updatedAt = Date.now(); }   // permission already granted
    return emit(s);
  }
  const prev = s.status;
  let status = STATUS_BY_EVENT[event] || s.status;
  if (p.session_id) s.sessionId = p.session_id;
  if (p.transcript_path) s.transcriptPath = p.transcript_path;
  if (event === 'UserPromptSubmit') {
    s.lastPrompt = String(p.prompt || '').trim().split(/\r?\n/)[0].slice(0, 300);
    s.everPrompted = true;
    s.message = '';
  } else if (event === 'Notification') {
    s.message = p.message || '';
    if (p.notification_type === 'idle_prompt') status = prev === 'waiting' ? 'waiting' : 'done';
  } else if (event === 'Stop' || event === 'SessionStart') {
    s.message = '';
  }
  if (event === 'Stop') {
    reconcileAgents(s, p.background_tasks);
    if (s.agents?.size) status = 'running';              // not done yet: agents are working in the background
  } else if (event === 'SessionEnd' || (event === 'SessionStart' && /^(startup|resume)$/.test(p.source || ''))) {
    s.agents?.clear(); s.agentQueue = [];
  }
  s.status = status;
  s.updatedAt = Date.now();
  if (status !== prev && (status === 'waiting' || status === 'done')) attention(s, status);
  emit(s);
  saveSoon();
}

// ------------------------------------------------------------------ third-party agents (Codex, Antigravity)
const okThread = (t) => typeof t === 'string' && /^[\w-]{8,80}$/.test(t);
const RUN_RE = /^(codex|agy|claude|peer)-[0-9a-f]{8}$/;
function onExtEvent(s, event, p) {
  const id = String(p.agent_id || '');
  if (!RUN_RE.test(id)) return;
  const E = ENGINES[engineOf(id)];
  s.extRuns ||= [];
  let run = s.extRuns.find(r => r.id === id);
  if (event === 'ExtStart') {
    if (!run) {
      const log = typeof p.log === 'string' && path.resolve(p.log).toLowerCase().startsWith(path.resolve(AGENT_LOGS).toLowerCase() + path.sep) ? path.resolve(p.log) : null;
      run = { id, engine: engineOf(id), desc: String(p.desc || E.label).slice(0, 200), thread: okThread(p.resume) ? p.resume : null, at: Date.now(), log };
      s.extRuns.push(run);
    }
    if (s.extRuns.length > 60) s.extRuns.shift();
    const bridge = [...(s.agents?.values() || [])].find(a => a.type === E.type && !RUN_RE.test(a.id) && !a.extRun);
    if (bridge) { bridge.extRun = id; run.agent = bridge.id; bridge.tool = E.label; }
    else addAgent(s, id, E.type, run.desc);
    const a = s.agents.get(run.agent || id); a.pid = Number(p.pid) || 0;
  } else if (!run) return;
  else if (event === 'ExtThread') { if (okThread(p.thread_id)) run.thread = p.thread_id; }
  else if (event === 'ExtTool') { const a = s.agents?.get(run.agent || id); if (a) a.tool = String(p.tool || '').slice(0, 60); }
  else if (event === 'ExtEnd') {
    if (okThread(p.thread_id)) run.thread = p.thread_id;
    run.ok = !!p.ok; run.ended = true;
    if (run.agent) { const a = s.agents?.get(run.agent); if (a) { a.pid = 0; a.tool = p.ok ? 'done' : 'error'; } }
    else s.agents?.delete(id);
  }
  s.updatedAt = Date.now();
  emit(s); saveSoon();
}
// Claude may end the run (stopping a background task) => no ExtEnd arrives; clean up the agent by PID
setInterval(() => {
  for (const s of sessions.values()) for (const a of [...(s.agents?.values() || [])]) {
    if (!isExtType(a.type) || !a.pid) continue;
    try { process.kill(a.pid, 0); } catch {
      const run = (s.extRuns || []).find(r => r.id === (a.extRun || a.id)); if (run) run.ended = true;
      if (a.extRun) a.pid = 0; else s.agents.delete(a.id);
      emit(s);
    }
  }
}, 5000);

// Codex thread transcript: ~/.codex/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl
async function findRollout(thread) {
  const suffix = `-${thread}.jsonl`;
  const days = [];
  for (let i = 0; i < 3; i++) { const d = new Date(Date.now() - i * 864e5); days.push(path.join(CODEX_SESSIONS, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))); }
  for (const dir of days) {
    try { const f = (await fs.promises.readdir(dir)).find(n => n.endsWith(suffix)); if (f) return path.join(dir, f); } catch { }
  }
  const walk = async (dir, depth) => {
    let list = []; try { list = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return null; }
    for (const e of list.sort((a, b) => b.name.localeCompare(a.name))) {
      if (e.isDirectory() && depth < 3) { const r = await walk(path.join(dir, e.name), depth + 1); if (r) return r; }
      else if (e.isFile() && e.name.endsWith(suffix)) return path.join(dir, e.name);
    }
    return null;
  };
  return walk(CODEX_SESSIONS, 0);
}
function parseCodexRollout(text) {
  const items = [];
  const clip = (t, n) => { t = String(t ?? ''); return t.length > n ? t.slice(0, n) + '\n… (truncated)' : t; };
  const texts = (c) => (Array.isArray(c) ? c : []).map(x => (x && typeof x.text === 'string' ? x.text : '')).join('').trim();
  for (const line of text.split('\n')) {
    if (!line.startsWith('{') || !line.includes('"item_completed"')) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    const it = d.type === 'event_msg' && d.payload?.type === 'item_completed' && d.payload.item;
    if (!it) continue;
    const tool = (name, t, result, error) => items.push({ role: 'tool', name, text: clip(t, 2000), result: result === undefined ? '' : clip(result, 3000), error: !!error });
    switch (it.type) {
      case 'UserMessage': { const t = texts(it.content); if (t) items.push({ role: 'user', text: clip(t, 6000) }); break; }
      case 'AgentMessage': { const t = texts(it.content); if (t) items.push({ role: 'assistant', text: t.slice(0, 60000) }); break; }
      case 'Reasoning': break;
      case 'CommandExecution': {
        const c = Array.isArray(it.command) ? it.command[it.command.length - 1] : it.command;
        tool('command', c, it.aggregated_output, it.exit_code !== undefined && String(it.exit_code) !== '0'); break;
      }
      case 'FileChange':
        tool('edit', Object.entries(it.changes || {}).map(([f, c]) => `${c?.type || 'change'} ${path.basename(f)}`).join('\n'), it.stdout || it.stderr, it.status && it.status !== 'completed'); break;
      case 'McpToolCall':
        tool(`${it.server || 'mcp'}.${it.tool || ''}`, JSON.stringify(it.arguments || {}), Array.isArray(it.result?.content) ? texts(it.result.content) : '', it.status && it.status !== 'completed'); break;
      case 'WebSearch': tool('search', it.query || ''); break;
      case 'ImageView': tool('image', String(it.path || '').replace(/^file:\/\/\//, '')); break;
      default: tool(String(it.kind || it.type || 'step'), it.revisedPrompt || it.savedPath || '');
    }
  }
  return items.slice(-200);
}

// Antigravity run log (stream-json from agy, first line = task from Orch)
function parseAgyLog(text) {
  const items = [];
  const clip = (t, n) => { t = String(t ?? ''); return t.length > n ? t.slice(0, n) + '\n… (truncated)' : t; };
  const steps = new Map();
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.orch_task !== undefined) { items.push({ role: 'user', text: clip(d.orch_task, 6000) }); steps.clear(); continue; }
    const u = d.event === 'step_update' && d.step_update;
    if (!u) continue;
    const key = u.step_index;
    if (u.step_type === 'agent_response') {
      let it = steps.get(key);
      if (!it) { it = { role: 'assistant', text: '' }; steps.set(key, it); items.push(it); }
      if (u.text_delta) it.text += u.text_delta;
    } else if (u.step_type === 'tool' && u.tool_info) {
      let it = steps.get(key);
      const ti = u.tool_info, prm = ti.parameters || {};
      const arg = prm.CommandLine || prm.Path || prm.AbsolutePath || prm.TargetFile || prm.Query || prm.Url || JSON.stringify(prm);
      if (!it) { it = { role: 'tool', name: String(ti.name || u.tool_name || 'tool'), text: clip(arg, 2000), result: null }; steps.set(key, it); items.push(it); }
      if (u.state === 'DONE' || u.state === 'ERROR') { it.result = clip(ti.error ? ti.error.message : ti.output || '', 3000); it.error = u.state === 'ERROR' || !!ti.error; }
    }
  }
  return items.filter(i => i.role !== 'assistant' || i.text.trim()).map(i => (i.role === 'assistant' ? { ...i, text: i.text.trim() } : i)).slice(-200);
}

function attention(s, status) {
  const focused = win && win.isFocused();
  if (focused && activeId === s.id) return;
  s.attention = true;
  if (win && !focused) win.flashFrame(true);
  if (!SMOKE && Notification.isSupported()) {
    const n = new Notification({
      title: tr(status === 'waiting' ? '{name} – waiting for you' : '{name} – done', { name: s.name }),
      body: s.message || s.lastPrompt || s.cwd,
      silent: false,
    });
    n.on('click', () => { if (win) { win.show(); win.focus(); } send('session:focus', s.id); });
    n.show();
  }
}

function startHookServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      if (req.url.startsWith('/peer/') && req.headers['x-orch-token'] === TOKEN) return peerHttp(req, res);
      if (req.method !== 'POST' || req.url !== '/hook' || req.headers['x-orch-token'] !== TOKEN) {
        res.writeHead(403); return res.end();
      }
      let body = '', tooBig = false;
      req.setEncoding('utf8');
      req.on('data', c => { if (tooBig) return; body += c; if (body.length > 2e6) { tooBig = true; body = ''; } });
      req.on('end', () => {
        res.writeHead(204); res.end();
        const tab = String(req.headers['x-orch-tab'] || '');
        const rawEvent = req.headers['x-orch-event'];
        try {
          if (rawEvent) {                                   // SSH: body = raw Claude payload (can be huge for PostToolUse)
            onHook(tab, String(rawEvent), tooBig ? {} : JSON.parse(body || '{}'));
          } else {
            const { event, payload } = JSON.parse(body);
            onHook(tab, event || payload?.hook_event_name, payload || {});
          }
        } catch { if (rawEvent) onHook(tab, String(rawEvent), {}); }
      });
    });
    srv.listen(0, '127.0.0.1', () => { hookPort = srv.address().port; resolve(); });
  });
}

// ------------------------------------------------------------------ sessions talking to each other (same folder)
// Agent A sends a message to session B ("call agent XY"): Orch pastes it into B's chat (if B is busy, it waits; if B is not
// running, it starts it), waits for the reply to finish and returns its text to A. A shows it as an agent; Preview shows B's chat.
const peerWaits = new Map();          // request id -> { from, to }
const normRemote = (d) => String(d || '~').trim().replace(/\/+$/, '').replace(/^~\//, '~/') || '~';
const sameFolder = (a, b) => a.id !== b.id && !isShell(a) && !isShell(b) && (isRemote(a) || isRemote(b)
  ? a.kind === 'ssh' && b.kind === 'ssh' && a.host === b.host && normRemote(a.cwd) === normRemote(b.cwd)
  : samePath(baseDir(a), baseDir(b)));        // worktrees of one folder count as the same folder
const peersOf = (s) => [...sessions.values()].filter(x => sameFolder(s, x));
const KIND_NAME = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', ssh: 'Claude (SSH)' };
function findPeer(s, name) {
  const n = String(name || '').trim().replace(/^["„“']|["“”']$/g, '').toLowerCase();
  const list = peersOf(s);
  const exact = list.filter(x => x.name.toLowerCase() === n);
  if (exact.length) return exact[0];
  const part = list.filter(x => x.name.toLowerCase().includes(n));
  return part.length === 1 ? part[0] : null;
}
// A waits for B, B waits for C … must not lead back to the caller (they would deadlock)
function wouldCycle(from, to) {
  const seen = new Set(); const stack = [to];
  while (stack.length) {
    const x = stack.pop(); if (x === from) return true; if (seen.has(x)) continue; seen.add(x);
    for (const w of peerWaits.values()) if (w.from === x) stack.push(w.to);
  }
  return false;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitUntil(fn, ms, what, job) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (job?.cancelled) throw new Error(job.why || 'cancelled'); const r = fn(); if (r) return r; await sleep(500); }
  throw new Error(`timed out (${what})`);
}
// text of the session's main conversation (for the reply and Preview)
async function mainItems(s) {
  if (M.isMainKind(s.kind)) { const r = await M.transcript(s, 0); return r.ok ? r.items : []; }
  if (s.kind === 'ssh') {
    if (!s.transcriptPath) return [];
    const r = await sshExec(s.host, `tail -c ${TRANSCRIPT_TAIL} -- ${shq(s.transcriptPath)}`, 30000);
    return r.ok ? parseTranscript(r.out) : [];
  }
  if (!s.transcriptPath || !fs.existsSync(s.transcriptPath)) return [];
  const st = await fs.promises.stat(s.transcriptPath);
  const len = Math.min(st.size, TRANSCRIPT_TAIL), buf = Buffer.alloc(len);
  const fh = await fs.promises.open(s.transcriptPath, 'r');
  try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
  return parseTranscript(buf.toString('utf8'));
}
// SSH session: the remote Claude calls the hook server with curl through the reverse tunnel (-R)
//   GET /peer/list · POST /peer/ask?to=<name> (body = message) · GET /peer/wait/<id>
// Reply within 9 min, otherwise AGENT_STILL_RUNNING with a command to keep waiting (the Bash tool limit is 10 min).
const peerHttpJobs = new Map();       // id -> { done, code, out, waiters }
function peerCurl(s, rport, pathPart) {
  return `curl -s --max-time 600 -H "x-orch-token: ${TOKEN}" -H "x-orch-tab: ${s.id}" "http://127.0.0.1:${rport}/peer/${pathPart}"`;
}
function peerAgentSsh(s, rport) {
  return {
    description: M.peerAgent('bash', s).description, tools: ['Bash'], model: 'haiku',
    prompt: `You are only a messenger between agent sessions in Orch. Never do the task yourself and never read, search or edit files.
- To list the sessions in this folder run: ${peerCurl(s, rport, 'list')}
- To deliver a message and get the reply, run exactly one Bash command (set timeout 600000); the first line of the body names the session:
curl -s --max-time 600 -X POST -H "x-orch-token: ${TOKEN}" -H "x-orch-tab: ${s.id}" --data-binary @- "http://127.0.0.1:${rport}/peer/ask" <<'PEER_MSG'
to: <session name>
<the message exactly as you received it>
PEER_MSG
If the session name is unclear, list the sessions first and pick the one the request means.
If the output contains AGENT_STILL_RUNNING, run the curl --wait command it prints and repeat until the reply arrives. Never give up while it is running.
Return the reply verbatim, including the last line naming the session. Do not summarize.`,
  };
}
function peerHttp(req, res) {
  const s = sessions.get(String(req.headers['x-orch-tab'] || ''));
  let replied = false, httpJob = null;
  const reply = (code, text) => { replied = true; res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); };
  if (!s) return reply(403, 'Orch: unknown session\n');
  const url = new URL(req.url, 'http://x');
  // SSH (curl): connection closed before the reply = the agent was stopped
  res.on('close', () => { peerLog('http close', req.url, `replied=${replied} peerId=${httpJob?.peerId} done=${httpJob?.done}`); if (!replied && httpJob?.peerId && !httpJob.done) cancelPeer(httpJob.peerId, 'the agent was stopped'); });
  const wait = (id) => {
    const job = peerHttpJobs.get(id);
    if (!job) return reply(404, 'Orch: request does not exist (already handled?)\n');
    httpJob = job;
    if (job.done) { peerHttpJobs.delete(id); return reply(200, job.out); }
    const t = setTimeout(() => { job.waiters.delete(fin); reply(200, `AGENT_STILL_RUNNING (${id}). Keep waiting with:\n${peerCurl(s, s.rport, 'wait/' + id)}\n`); }, 540000);
    const fin = () => { clearTimeout(t); peerHttpJobs.delete(id); reply(200, job.out); };
    job.waiters.add(fin);
  };
  if (req.method === 'GET' && url.pathname === '/peer/list') return onPeer({ list: true }, s, (code, out) => reply(200, out));
  if (req.method === 'GET' && url.pathname.startsWith('/peer/wait/')) return wait(url.pathname.slice(11));
  if (req.method === 'POST' && url.pathname === '/peer/ask') {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { if (body.length < 2e5) body += c; });
    req.on('end', () => {
      const id = crypto.randomBytes(8).toString('hex');
      const job = { done: false, out: '', waiters: new Set() };
      peerHttpJobs.set(id, job);
      let to = url.searchParams.get('to') || '', task = body.replace(/\r/g, '').trim();
      const m = task.match(/^to:[ \t]*(.+)\n?/i);                   // first line of the body: "to: <name>"
      if (m) { to = to || m[1].trim(); task = task.slice(m[0].length).trim(); }
      onPeer({ to, task, httpJob: job }, s, (code, out) => {
        job.done = true; job.out = out;
        for (const w of job.waiters) w();
      });
      wait(id);
    });
    return;
  }
  reply(404, 'Orch: unknown request\n');
}

async function onPeer(req, s, answer) {
  if (!M.config().peers) return answer(2, 'Orch: messaging between sessions is turned off in Settings.\n');
  if (req.list || !req.to) {
    const list = peersOf(s);
    return answer(0, list.length
      ? `Sessions in the same folder (${s.cwd}):\n` + list.map(x => `- "${x.name}" (${KIND_NAME[x.kind] || x.kind}, ${x.running ? x.status : 'not running'})${x.lastPrompt ? ' – last prompt: ' + x.lastPrompt.slice(0, 80) : ''}`).join('\n') + '\n'
      : `There is no other session in this folder (${s.cwd}).\n`);
  }
  const t = findPeer(s, req.to);
  if (!t) return answer(1, `There is no session "${req.to}" in this folder. Available: ${peersOf(s).map(x => '"' + x.name + '"').join(', ') || 'none'}.\n`);
  if (wouldCycle(s.id, t.id)) return answer(1, `"${t.name}" is itself waiting for a reply from this session – the message would loop.\n`);
  const id = 'peer-' + crypto.randomBytes(4).toString('hex');
  const job = { cancelled: false, delivered: false, target: t };
  job.cancelledP = new Promise((_, rej) => { job.cancel = (why) => rej(new Error(why)); });
  job.cancelledP.catch(() => { });
  peerJobs.set(id, job);
  if (req.httpJob) req.httpJob.peerId = id;
  peerLog('start', id, 'to', t.name);
  const first = String(req.task).split('\n')[0].slice(0, 80);
  onExtEvent(s, 'ExtStart', { agent_id: id, desc: `${t.name}: ${first}`, pid: 0 });
  const run = (s.extRuns || []).find(r => r.id === id); if (run) run.target = t.id;
  const tool = (x) => onExtEvent(s, 'ExtTool', { agent_id: id, tool: x });
  peerWaits.set(id, { from: s.id, to: t.id });
  // one message at a time (a chat cannot be written to concurrently)
  const prev = t.peerQueue || Promise.resolve();
  let release; t.peerQueue = new Promise(r => { release = r; });
  try {
    tool('queued'); await Promise.race([prev, job.cancelledP]);
    if (!t.running || !ptys.has(t.id)) {
      tool('starting'); startPty(t, {});
      await waitUntil(() => ptys.has(t.id) && Date.now() - (t.startedAt || 0) > 4000 && Date.now() - (t.lastOut || 0) > 1500, 90000, 'start session', job);
    }
    tool('waiting until it is free');
    await waitUntil(() => { if (!ptys.has(t.id)) throw new Error(`session "${t.name}" exited`); return !['running', 'waiting'].includes(t.status); }, 6 * 3600e3, 'the session is still busy', job);
    if (job.cancelled) throw new Error(job.why || 'cancelled');
    const marker = `[orch ${id}]`;
    const msg = `${marker} Message from agent "${s.name}" (another session in this folder, ${KIND_NAME[s.kind] || s.kind}). Reply to it normally – your reply is sent back to it automatically.\n\n${req.task}`;
    const sentAt = Date.now();
    job.lines = msg.split('\n').length;
    const p = ptys.get(t.id);
    p.write('\x1b[200~' + msg.replace(/\r?\n/g, '\r') + '\x1b[201~');
    await sleep(700); p.write('\r'); job.delivered = true; peerLog('delivered', id);
    tool('writing');
    await waitUntil(() => { if (!ptys.has(t.id)) throw new Error(`session "${t.name}" exited`); return t.status === 'running' || (t.updatedAt > sentAt && t.status === 'done'); }, 120000, 'the session did not pick up the message', job);
    await waitUntil(() => { if (!ptys.has(t.id)) throw new Error(`session "${t.name}" exited`); return t.status === 'done' || t.status === 'idle'; }, 6 * 3600e3, 'reply', job);
    await sleep(1500);                                           // transcript is still being written
    let reply = '';
    for (let i = 0; i < 6 && !reply; i++) {
      const items = await mainItems(t);
      const k = items.map(x => x.role === 'user' && x.text.includes(marker)).lastIndexOf(true);
      if (k >= 0) reply = items.slice(k + 1).filter(x => x.role === 'assistant').map(x => x.text).join('\n\n').trim();
      if (!reply) await sleep(1500);
    }
    if (!reply) reply = '(could not read the reply from the transcript – look at the session chat)';
    answer(0, `${reply}\n\n[reply from session "${t.name}"]\n`);
    onExtEvent(s, 'ExtEnd', { agent_id: id, ok: true });
  } catch (e) {
    answer(1, `Orch: the message for "${t.name}" could not be delivered: ${e.message}\n`);
    onExtEvent(s, 'ExtEnd', { agent_id: id, ok: false });
  } finally { peerWaits.delete(id); peerJobs.delete(id); release(); }
}
// cancelling a message: if queued it is not delivered; if already delivered the target session interrupts it (Esc), as if the user stopped it
const peerJobs = new Map();
const peerLog = (...a) => { if (SMOKE) try { fs.appendFileSync(path.join(SMOKE, 'peer.log'), new Date().toISOString().slice(11, 23) + ' ' + a.join(' ') + '\n'); } catch { } };
function cancelPeer(id, why) {
  const job = peerJobs.get(id);
  peerLog('cancel', id, why, job ? `delivered=${job.delivered} cancelled=${job.cancelled} target=${job.target.status}` : 'NO JOB');
  if (!job || job.cancelled) return;
  job.cancelled = true; job.why = why || 'cancelled';
  const t = job.target, p = ptys.get(t.id);
  if (job.delivered && p && ['running', 'waiting'].includes(t.status)) {
    try { p.write('\x1b'); } catch { }                         // interrupt (like Ctrl+C while running)
    // After an Esc interrupt Claude sends no Stop => fix the status manually (the next hook may set it back to "running").
    // It may put the interrupted message back into the input box => clear it with Ctrl+U (deletes the line; does nothing in
    // an empty box – unlike Ctrl+C, which in an empty box would arm Claude's exit). Twice, in case it comes back later.
    if (t.kind === 'claude' || t.kind === 'ssh') {
      const kill = '\x15'.repeat(2 * (job.lines || 1) + 6);
      for (const ms of [1800, 4000]) setTimeout(() => { if (ptys.get(t.id) === p && !['running', 'waiting'].includes(t.status)) { try { p.write(kill); } catch { } } }, ms);
    }
    setTimeout(() => { if (['running', 'waiting'].includes(t.status)) { t.status = 'idle'; t.message = ''; t.updatedAt = Date.now(); emit(t); } }, 1500);
  }
  job.cancel(job.why);
}

// ------------------------------------------------------------------ Codex / Antigravity as the main agent, settings
const M = require('./mains')({
  sessions, ptys, emit, saveSoon, attention, replaceLimits, findRollout, parseCodexRollout,
  DATA_DIR, TMP, TOKEN, AGENT_LOGS, EXT_AGENT, CLAUDE, CODEX, AGY, NODE, CODEX_SESSIONS, SMOKE, hookPort: () => hookPort, onPeer, t: tr, onLang: (l) => I18N.setLang(l), peerNames: (s) => peersOf(s).map(x => x.name),
});
I18N.setLang(M.config().lang);
ipcMain.handle('config:get', () => M.config());
ipcMain.handle('config:set', (_e, c) => M.setConfig(c));
ipcMain.handle('cli:status', (_e, force) => M.cliStatus(!!force));
ipcMain.handle('models:list', (_e, kind) => (M.isMainKind(kind) ? M.models(kind) : []));
ipcMain.handle('model:picked', (_e, id, pick) => { const s = sessions.get(id); if (s && M.isMainKind(s.kind) && pick) M.picked(s, pick); });

// ------------------------------------------------------------------ PTY
function startPty(s, { fresh = false } = {}) {
  if (ptys.has(s.id)) return;
  const env = { ...process.env, ORCH_TAB_ID: s.id, ORCH_PORT: String(hookPort), ORCH_TOKEN: TOKEN,
    TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'orch' };
  delete env.NO_COLOR;          // the terminal supports colors; NO_COLOR inherited from the parent would strip Claude's colors
  delete env.FORCE_COLOR;
  // variables of a parent Claude session (when orch is started from a Claude terminal) must not leak through
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k === 'CLAUDE_PID' || /^CLAUDE_CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT|EXECPATH|SSE)/.test(k)) delete env[k];
  }
  if (!NODE) env.ELECTRON_RUN_AS_NODE = '1';
  env.ORCH_AGENT_LOGS = AGENT_LOGS;
  env.ORCH_SPOOL = path.join(TMP, 'spool');
  let file, args;
  if (M.isMainKind(s.kind)) {
    ({ file, args } = M.command(s, fresh));
    if (!file) { send('pty:data', s.id, `\r\n\x1b[31m${tr('{cli} CLI is not installed (see ⚙ Settings).', { cli: M.LABEL[s.kind] })}\x1b[0m\r\n`); return; }
  } else if (s.kind === 'shell') {
    file = IS_WIN ? (process.env.ComSpec || 'cmd.exe') : (process.env.SHELL || '/bin/bash');
    args = IS_WIN ? [] : ['-l'];
  } else if (s.kind === 'sshshell') {
    file = SSH;
    // if the folder does not exist, stay in the home folder
    args = ['-t', '-o', 'ServerAliveInterval=30', s.host, `cd ${remoteDir(s.cwd)}; exec "${'${SHELL:-/bin/sh}'}" -l`];
  } else if (s.kind === 'ssh') {
    ({ file, args } = sshCommand(s, fresh));
  } else {
    file = CLAUDE;
    args = ['--settings', HOOKS_FILE];
    const canResume = !fresh && s.sessionId && s.transcriptPath && fs.existsSync(s.transcriptPath);
    if (canResume) args.push('--resume', s.sessionId, ...(s.forkOnce ? ['--fork-session'] : []));   // fork: a new conversation from this one
    else {
      s.sessionId = s.sessionId && !s.transcriptPath ? s.sessionId : crypto.randomUUID();
      args.push('--session-id', s.sessionId);
    }
    delete s.forkOnce;
    const agentsJson = extAgentsJson(s);
    if (agentsJson) args.push('--agents', agentsJson);
    if (SMOKE && process.env.ORCH_SMOKE_CLAUDE_ARGS) args.push(...process.env.ORCH_SMOKE_CLAUDE_ARGS.split(' '));
  }
  let p;
  try {
    p = pty.spawn(file, args, { name: 'xterm-256color', cols: lastSize.cols, rows: lastSize.rows, cwd: isRemote(s) ? os.homedir() : s.cwd, env });
  } catch (e) {
    send('pty:data', s.id, `\r\n\x1b[31m${tr('Failed to start {file}: {err}', { file, err: e.message })}\x1b[0m\r\n`);
    return;
  }
  ptys.set(s.id, p);
  Object.assign(s, { running: true, status: isShell(s) ? 'running' : 'idle', exitCode: null, updatedAt: Date.now() });
  if (s.kind === 'ssh') s.everStarted = true;
  s.startedAt = Date.now(); s.lastOut = Date.now();
  if (M.isMainKind(s.kind)) M.started(s);
  p.onData(d => {
    s.lastOut = Date.now();
    send('pty:data', s.id, d); if (M.isMainKind(s.kind)) M.onData(s, d); });
  p.onExit(({ exitCode }) => {
    ptys.delete(s.id);
    for (const [id, w] of peerWaits) if (w.from === s.id) cancelPeer(id, 'the calling session exited');
    Object.assign(s, { running: false, status: 'stopped', exitCode, updatedAt: Date.now(), agents: new Map(), agentQueue: [] });
    send('pty:data', s.id, `\r\n\x1b[2m${tr('[process exited{code} – Enter = restart]', { code: exitCode ? tr(' (code {code})', { code: exitCode }) : '' })}\x1b[0m\r\n`);
    emit(s);
    saveSoon();
  });
  emit(s);
  saveSoon();
}

// ------------------------------------------------------------------ SSH
// The remote claude gets hooks/statusline inline via --settings; they send events with curl
// through the reverse tunnel (-R) back to the local hook server. Nothing is installed on the remote machine.
const shq = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;   // POSIX single-quote
function remoteDir(d) {
  d = String(d || '~').trim() || '~';
  if (d === '~') return '"$HOME"';
  if (d.startsWith('~/')) return '"$HOME"/' + shq(d.slice(2));
  return shq(d);
}
function sshCommand(s, fresh) {
  const rport = 20000 + Math.floor(Math.random() * 40000);
  const post = (ev) => `curl -s -m 3 -o /dev/null -X POST -H "content-type: application/json" -H "x-orch-token: ${TOKEN}" `
    + `-H "x-orch-tab: ${s.id}" -H "x-orch-event: ${ev}" --data-binary @- http://127.0.0.1:${rport}/hook || true`;
  const hooks = {};
  for (const ev of HOOK_EVENTS) hooks[ev] = hookEntry(ev, post(ev));
  const settings = JSON.stringify({ hooks, statusLine: { type: 'command', command: post('StatusLine'), padding: 0 }, tui: TUI });
  let claudeArgs = '--settings ' + shq(settings);
  s.rport = rport;
  if (M.config().peers) claudeArgs += ' --agents ' + shq(JSON.stringify({ peer: peerAgentSsh(s, rport) }));
  if (!fresh && s.sessionId && s.everPrompted) claudeArgs += ' --resume ' + shq(s.sessionId);
  else { s.sessionId = crypto.randomUUID(); claudeArgs += ' --session-id ' + shq(s.sessionId); }
  const remote = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:/usr/local/bin:$PATH"; `
    + `cd ${remoteDir(s.cwd)} && exec claude ${claudeArgs}`;
  return {
    file: SSH,
    args: ['-t', '-o', 'ServerAliveInterval=30', '-o', 'ExitOnForwardFailure=no',
      '-R', `${rport}:127.0.0.1:${hookPort}`, s.host, remote],
  };
}

function sshExec(host, cmd, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(SSH, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, cmd], { windowsHide: true, timeout, maxBuffer: 4e6 },
      (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') }));
  });
}

function sshHosts() {
  const hosts = new Set();
  try {
    for (const line of fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*Host\s+(.+)$/i);
      if (m) for (const h of m[1].split(/\s+/)) if (h && !/[*?!]/.test(h) && h !== 'github.com') hosts.add(h);
    }
  } catch { /* no config */ }
  for (const s of sessions.values()) if (isRemote(s) && s.host) hosts.add(s.host);
  return [...hosts];
}

// uploads local files to the remote machine (/tmp/orch-pastes) and returns the remote paths
async function uploadToRemote(s, localPaths) {
  const dir = '/tmp/orch-pastes';
  await sshExec(s.host, `mkdir -p ${dir}`);
  const out = [];
  for (const lp of localPaths) {
    const name = `${Date.now().toString(36)}-${path.basename(lp).replace(/[^\w.-]+/g, '_')}`;
    const ok = await new Promise((resolve) => execFile(SCP, ['-q', '-o', 'BatchMode=yes', lp, `${s.host}:${dir}/${name}`],
      { windowsHide: true, timeout: 120000 }, (err) => resolve(!err)));
    if (ok) out.push(`${dir}/${name}`);
  }
  return out;
}

function uniqueName(base) {
  const taken = new Set([...sessions.values()].map(s => s.name));
  let name = base, n = 2;
  while (taken.has(name)) name = `${base} ${n++}`;
  return name;
}

// ------------------------------------------------------------------ Git panel (commit, push, pull request)
require('./gitpanel')({ ipcMain, sessions, isRemote, sshExec, shq, remoteDir, GH: exe('gh') });

// ------------------------------------------------------------------ conversation history (search, resume, fork)
require('./history')({ ipcMain, DATA_DIR, CODEX_SESSIONS, sessions, onOpen: openFromHistory });
function openFromHistory(e, { fork }) {
  const kind = { claude: 'claude', codex: 'codex', agy: 'agy' }[e && e.agent];
  if (!kind || !/^[\w-]{8,80}$/.test(String(e.sessionId || '')) || !e.file || !fs.existsSync(e.file)) throw new Error(tr('This conversation no longer exists.'));
  if (fork && kind !== 'claude') throw new Error(tr('Only Claude conversations can be forked.'));
  const open = [...sessions.values()].find(x => x.sessionId === e.sessionId);
  if (open && !fork) { if (!open.running) startPty(open, {}); return publicSession(open); }
  if (!e.cwd) throw new Error(tr('The folder of this conversation is not known, so it cannot be resumed here.'));
  if (!fs.existsSync(e.cwd)) throw new Error(tr('The folder of this conversation no longer exists: {dir}', { dir: e.cwd }));
  const title = String(e.title || '').replace(/\s+/g, ' ').trim();
  const short = title.length > 40 ? title.slice(0, 38).trim() + '…' : title || path.basename(e.cwd);
  const s = {
    id: crypto.randomBytes(4).toString('hex'), name: uniqueName((fork ? tr('fork') + ': ' : '') + short), cwd: e.cwd, kind,
    sessionId: e.sessionId, transcriptPath: e.file, everPrompted: true, createdAt: Date.now(), updatedAt: Date.now(),
    status: 'stopped', running: false, lastPrompt: '', message: '', title: '', attention: false, forkOnce: !!fork,
  };
  sessions.set(s.id, s);
  emit(s);
  startPty(s, {});
  return publicSession(s);
}

// ------------------------------------------------------------------ git worktrees
// A session can get its own git worktree (<repo>/.worktrees/<branch>), so several agents can work on one
// repository in parallel without touching each other's files. The session simply runs in the worktree folder,
// so it works the same for Claude, Codex, Antigravity and CMD (resume, transcripts and the preview included).
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const baseDir = (s) => (s.worktree && s.worktree.base) || s.cwd;   // the folder the user picked
function git(cwd, args, timeout = 60000) {
  return new Promise((resolve, reject) => execFile('git', ['-c', 'safe.directory=*', '-C', cwd, ...args],
    { windowsHide: true, timeout, maxBuffer: 4e6 }, (err, out, errOut) => {
      if (!err) return resolve(String(out).trim());
      const msg = String(errOut || '').trim() || err.message;
      reject(new Error(msg.split(/\r?\n/).filter(l => l && !/^Preparing worktree/.test(l)).map(l => l.replace(/^(fatal|error): /, ''))
        .slice(0, 3).join(' ').slice(0, 300)));
    }));
}
async function createWorktree(cwd, wanted) {
  let top, common, prefix;
  try {
    top = path.resolve(await git(cwd, ['rev-parse', '--show-toplevel']));
    common = path.resolve(cwd, await git(cwd, ['rev-parse', '--git-common-dir']));
    prefix = await git(cwd, ['rev-parse', '--show-prefix']);        // picked subfolder relative to the repository root
  } catch (e) {
    throw new Error(/ENOENT/.test(e.message) ? tr('git is not installed') : tr('{dir} is not a git repository', { dir: cwd }));
  }
  // worktrees live next to the main working tree, even when the picked folder is itself a linked worktree
  const root = path.basename(common).toLowerCase() === '.git' ? path.dirname(common) : top;
  const branch = String(wanted || '').trim().replace(/[^\w./-]+/g, '-').replace(/\.{2,}/g, '.').replace(/\/{2,}/g, '/')
    .replace(/^[-./]+|[-./]+$/g, '').replace(/\.lock$/i, '') || 'orch-' + crypto.randomBytes(3).toString('hex');
  try { await git(top, ['check-ref-format', '--branch', branch]); } catch { throw new Error(tr('"{branch}" is not a valid branch name', { branch })); }
  const dirName = branch.replace(/\//g, '-');
  let dir = path.join(root, '.worktrees', dirName), n = 2;
  while (fs.existsSync(dir)) dir = path.join(root, '.worktrees', `${dirName}-${n++}`);
  // keep .worktrees/ out of `git status` of the main working tree (local exclude, nothing is committed)
  try {
    const ex = path.join(common, 'info', 'exclude');
    const cur = fs.existsSync(ex) ? fs.readFileSync(ex, 'utf8') : '';
    if (!/^\/?\.worktrees\/?[ \t]*$/m.test(cur)) {
      fs.mkdirSync(path.dirname(ex), { recursive: true });
      fs.appendFileSync(ex, (cur && !cur.endsWith('\n') ? '\n' : '') + '/.worktrees/\n');
    }
  } catch { /* not essential */ }
  let exists = true;
  try { await git(top, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + branch]); } catch { exists = false; }
  // an existing branch is checked out as is; otherwise a new branch starts from the current commit of the picked folder
  await git(top, exists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, 'HEAD']);
  const sub = path.resolve(dir, prefix);                                   // same subfolder as the picked one
  return { base: cwd, path: dir, branch, cwd: fs.existsSync(sub) ? sub : dir };
}
// removing a session with its own worktree: ask whether to delete the worktree folder too (the branch is kept)
async function removeWorktree(s) {
  const wt = s.worktree;
  if (!wt || !fs.existsSync(wt.path)) return true;
  if ([...sessions.values()].some(x => x !== s && x.worktree && samePath(x.worktree.path, wt.path))) return true;
  const r = SMOKE ? { response: Number(process.env.ORCH_SMOKE_WT_REMOVE || 0) } : await dialog.showMessageBox(win, {
    type: 'question', noLink: true, defaultId: 0, cancelId: 2,
    buttons: [tr('Remove session and worktree'), tr('Remove session only'), tr('Cancel')],
    message: tr('Also delete the worktree of "{name}"?', { name: s.name }),
    detail: tr('The folder {dir} will be deleted. Branch "{branch}" and its commits are kept. A worktree with uncommitted changes is never deleted.', { dir: wt.path, branch: wt.branch }),
  });
  if (r.response === 2) return false;
  if (r.response === 1) return true;
  const p = ptys.get(s.id);
  if (p) { p.kill(); await sleep(800); }
  try { await git(baseDir(s), ['worktree', 'remove', wt.path]); }
  catch (e) {
    if (!SMOKE) await dialog.showMessageBox(win, { type: 'warning', noLink: true, message: tr('The worktree was kept'), detail: e.message });
    return false;
  }
  return true;
}

// ------------------------------------------------------------------ IPC
ipcMain.handle('sessions:list', () => [...sessions.values()].map(publicSession));
ipcMain.handle('limits:get', () => limits);

// sidebar layout: array of "sessionId" | { group, name, collapsed, items: [sessionId] }
const LAYOUT = path.join(DATA_DIR, 'layout.json');
function cleanLayout(v) {
  const str = (x) => typeof x === 'string' && x.length > 0 && x.length < 100;
  return (Array.isArray(v) ? v : []).slice(0, 2000).map(n => str(n) ? n : n && str(n.group)
    ? { group: n.group, name: String(n.name || tr('Folder')).slice(0, 80), collapsed: !!n.collapsed, items: (Array.isArray(n.items) ? n.items : []).filter(str) } : null).filter(Boolean);
}
ipcMain.handle('layout:get', () => { try { return cleanLayout(JSON.parse(fs.readFileSync(LAYOUT, 'utf8'))); } catch { return []; } });
ipcMain.handle('layout:set', (_e, v) => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(LAYOUT + '.tmp', JSON.stringify(cleanLayout(v), null, 1), 'utf8');
  fs.renameSync(LAYOUT + '.tmp', LAYOUT);
});

ipcMain.handle('session:create', async (_e, { cwd, name, kind, host, worktree }) => {
  const isSsh = kind === 'ssh' || kind === 'sshshell';
  if (isSsh) { if (!host) throw new Error(tr('Missing host')); cwd = (cwd || '~').trim() || '~'; }
  else if (!cwd || !fs.existsSync(cwd)) throw new Error(tr('Folder does not exist'));
  let wt;
  if (worktree && !isSsh) {
    wt = await createWorktree(cwd, worktree.branch || name);
    cwd = wt.cwd; delete wt.cwd;
  }
  const base = isSsh ? `${host.split('.')[0]}:${cwd === '~' ? '~' : path.posix.basename(cwd)}` : wt ? wt.branch : (path.basename(cwd) || cwd);
  const s = {
    id: crypto.randomBytes(4).toString('hex'),
    name: uniqueName((name || '').trim() || base),
    cwd, kind: isSsh ? kind : ['shell', 'codex', 'agy'].includes(kind) ? kind : 'claude', host: isSsh ? host : undefined, worktree: wt,
    sessionId: null, transcriptPath: null, createdAt: Date.now(), updatedAt: Date.now(),
    status: 'stopped', running: false, lastPrompt: '', message: '', title: '', attention: false,
  };
  sessions.set(s.id, s);
  emit(s);
  startPty(s, { fresh: true });
  return publicSession(s);
});

ipcMain.handle('session:start', (_e, id, opts) => { const s = sessions.get(id); if (s) startPty(s, opts || {}); });
ipcMain.handle('session:kill', (_e, id) => { const p = ptys.get(id); if (p) p.kill(); });
ipcMain.handle('session:remove', async (_e, id) => {
  const s = sessions.get(id); if (!s) return false;
  if (!(await removeWorktree(s))) return false;
  const p = ptys.get(id); if (p) p.kill();
  sessions.delete(id); send('session:removed', id); saveSoon();
  return true;
});
ipcMain.handle('session:rename', (_e, id, name) => {
  const s = sessions.get(id); if (!s || !name.trim()) return;
  s.name = name.trim(); emit(s); saveSoon();
});
ipcMain.handle('session:active', (_e, id) => {
  activeId = id;
  const s = sessions.get(id);
  if (s && s.attention) { s.attention = false; emit(s); }
  if (s) refreshBranch(s, true);
});
ipcMain.handle('git:branch', (_e, id) => { const s = sessions.get(id); if (s) { branchCache.delete(s.cwd); refreshBranch(s, true); } });
ipcMain.handle('session:title', (_e, id, title) => {
  const s = sessions.get(id); if (!s) return;
  s.title = String(title || '').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 120); // strip the "✳ " spinner
  emit(s); saveSoon();
});

ipcMain.on('pty:write', (_e, id, data, command) => {
  const p = ptys.get(id); if (!p) return;
  p.write(data);
  const s = sessions.get(id); if (s && !command && M.isMainKind(s.kind)) M.onInput(s, data);
});
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  if (cols > 1 && rows > 1) lastSize = { cols, rows };
  const p = ptys.get(id);
  if (p && cols > 1 && rows > 1) { try { p.resize(cols, rows); } catch { /* the process just exited */ } }
});

// Ctrl+V: image => saves a PNG and returns its path; files from Explorer => paths; otherwise text
// (Electron 45: async W3C-like API – clipboard.read() => ClipboardItem[])
const IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
ipcMain.handle('clipboard:paste', async () => {
  let items = [];
  try { items = await clipboard.read(); } catch { /* empty clipboard */ }
  const types = items.flatMap(i => i.types);
  // 1) files copied in Explorer
  for (const it of items) {
    if (it.types.includes('text/uri-list')) {
      const uris = (await (await it.getType('text/uri-list')).text()).split(/\r?\n/).filter(u => u.startsWith('file:'));
      const paths = uris.map(u => quoteIfNeeded(require('url').fileURLToPath(u)));
      if (paths.length) return { text: paths.join(' ') + ' ', types };
    }
  }
  // 2) text takes precedence (e.g. Excel cells carry both text and an image)
  for (const it of items) {
    if (it.types.includes('text/plain')) {
      const text = await (await it.getType('text/plain')).text();
      if (text) return { text, types };
    }
  }
  // 3) image => PNG file => paste its path (Claude Code turns it into an attachment)
  for (const it of items) {
    const t = it.types.find(x => IMAGE_EXT[x]) || it.types.find(x => x.startsWith('image/'));
    if (!t) continue;
    const buf = Buffer.from(await (await it.getType(t)).arrayBuffer());
    fs.mkdirSync(PASTES, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*/, '');
    const file = path.join(PASTES, `paste-${stamp}-${crypto.randomBytes(2).toString('hex')}.${IMAGE_EXT[t] || 'png'}`);
    fs.writeFileSync(file, buf);
    return { text: quoteIfNeeded(file) + ' ', image: true, types };
  }
  return { text: '', types };
});
ipcMain.handle('clipboard:copy', (_e, text) => clipboard.writeText(text));
ipcMain.handle('image:save', async (_e, bytes, mime, id) => {
  fs.mkdirSync(PASTES, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').replace(/\..*/, '');
  const file = path.join(PASTES, `paste-${stamp}-${crypto.randomBytes(2).toString('hex')}.${IMAGE_EXT[mime] || 'png'}`);
  fs.writeFileSync(file, Buffer.from(bytes));
  const s = id && sessions.get(id);
  if (s && isRemote(s)) {
    const [remote] = await uploadToRemote(s, [file]);
    return remote || '';
  }
  return quoteIfNeeded(file);
});
// dropped / copied files: for SSH sessions upload them to the remote machine
ipcMain.handle('files:prepare', async (_e, id, paths) => {
  const s = sessions.get(id);
  if (s && isRemote(s)) return (await uploadToRemote(s, paths)).map(p => shq(p).replace(/^'(\S+)'$/, '$1'));
  return paths.map(quoteIfNeeded);
});
// ------------------------------------------------------------------ conversation transcript for the Preview panel
const TRANSCRIPT_TAIL = 3e6;
// agent = agent conversation: also tool calls and (truncated) results
function toolSummary(b) {
  const i = b.input || {};
  const main = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || i.prompt || i.skill || '';
  return { role: 'tool', name: String(b.name || 'tool'), text: String(main || (Object.keys(i).length ? JSON.stringify(i) : '')).slice(0, 2000), result: null };
}
function resultText(b) {
  const c = b.content;
  const t = typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (x && x.type === 'text' ? x.text : x ? `[${x.type}]` : '')).join('\n') : '';
  return t.length > 3000 ? t.slice(0, 3000) + '\n… (truncated)' : t;
}
function parseTranscript(text, agent = false) {
  const items = [];
  const calls = new Map();
  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;                 // the first line may be cut off
    let d; try { d = JSON.parse(line); } catch { continue; }
    if ((d.type !== 'assistant' && d.type !== 'user') || d.isMeta || (d.isSidechain && !agent) || !d.message) continue;
    const c = d.message.content;
    if (agent && Array.isArray(c)) {
      for (const b of c) {
        if (b?.type === 'text' && String(b.text || '').trim()) items.push({ role: d.type, text: String(b.text).trim().slice(0, d.type === 'user' ? 6000 : 60000) });
        else if (b?.type === 'tool_use') { const t = toolSummary(b); calls.set(b.id, t); items.push(t); }
        else if (b?.type === 'tool_result') { const t = calls.get(b.tool_use_id); if (t) { t.result = resultText(b); t.error = !!b.is_error; } }
      }
      continue;
    }
    const parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter(b => b && b.type === 'text').map(b => String(b.text || '')) : [];
    for (const t of parts) {
      const x = t.trim();
      if (!x || (d.type === 'user' && x.startsWith('<'))) continue;   // <command-name>, <system-reminder> etc.
      items.push({ role: d.type, text: d.type === 'user' ? x.slice(0, agent ? 6000 : 1500) : x });
    }
  }
  return items.slice(agent ? -200 : -60);
}
// agent conversations sit next to the session transcript: <transcript>/subagents/agent-<id>.jsonl (+ .meta.json with the description)
const agentDir = (s) => `${s.transcriptPath.replace(/\.jsonl$/i, '')}/subagents`;
const okAgentId = (a) => /^[\w-]{1,80}$/.test(String(a || ''));
ipcMain.handle('agents:list', async (_e, id) => {
  const s = sessions.get(id);
  if (!s) return [];
  const extRuns = () => (s.extRuns || []).filter(r => !r.agent).map(r => ({ id: r.id, type: ENGINES[r.engine]?.type || r.engine, desc: `${ENGINES[r.engine]?.label || r.engine} · ${r.desc}`, t: r.at }));
  if (!s.transcriptPath || !/\.jsonl$/i.test(s.transcriptPath)) return extRuns().map(({ t, ...a }) => a).reverse();
  const out = [];
  const add = (name, txt) => {
    const m = name.match(/^agent-([\w-]+)\.meta\.json$/); if (!m) return;
    let j = {}; try { j = JSON.parse(txt); } catch { }
    const type = String(j.agentType || 'agent'), d = String(j.description || '').slice(0, 200);
    const E = Object.values(ENGINES).find(e => e.type === type);
    out.push({ id: m[1], type, desc: E ? `${E.label} · ${d}` : d, t: 0 });
  };

  try {
    if (s.kind === 'ssh') {
      const r = await sshExec(s.host, `cd ${shq(agentDir(s))} 2>/dev/null && ls -t | grep '[.]meta[.]json$' | head -40 | while IFS= read -r f; do printf '%s\\t' "$f"; tr -d '\\n' < "$f"; echo; done`);
      for (const l of r.out.split('\n')) { const k = l.indexOf('\t'); if (k > 0) add(l.slice(0, k), l.slice(k + 1)); }
    } else {
      const dir = agentDir(s);
      const names = (await fs.promises.readdir(dir)).filter(n => n.endsWith('.meta.json'));
      const st = await Promise.all(names.map(async n => ({ n, t: (await fs.promises.stat(path.join(dir, n))).birthtimeMs })));
      for (const { n, t } of st.sort((a, b) => b.t - a.t).slice(0, 40)) { add(n, await fs.promises.readFile(path.join(dir, n), 'utf8')); out[out.length - 1].t = t; }
    }
  } catch { /* no agents */ }
  return [...out, ...extRuns()].sort((a, b) => b.t - a.t).map(({ t, ...a }) => a);
});
ipcMain.handle('transcript:get', async (_e, id, since, agentId) => {
  const s = sessions.get(id);
  if (agentId && !okAgentId(agentId)) return { ok: false, error: 'Invalid agent.' };
  if (s && !agentId && M.isMainKind(s.kind)) { try { return await M.transcript(s, since); } catch { return { ok: false, error: 'Could not load the conversation.' }; } }
  const run = s && agentId && (s.extRuns || []).findLast(r => r.id === agentId || r.agent === agentId);
  if (run || (agentId && RUN_RE.test(agentId))) {
    if (!run) return { ok: false, error: 'The agent is starting…' };
    try {
      if (run.engine === 'peer') {
        const t = sessions.get(run.target);
        if (!t) return { ok: false, error: 'The session no longer exists.' };
        let mt = 0; try { if (!isRemote(t)) mt = fs.statSync(t.transcriptPath).mtimeMs; } catch { }
        if (since && mt && mt === since) return { ok: true, unchanged: true };
        return { ok: true, mtime: mt, items: await mainItems(t) };
      }
      if (run.engine === 'agy') {               // whole thread = logs of all runs with the same thread
        const runs = run.thread ? (s.extRuns || []).filter(r => r.engine === 'agy' && r.thread === run.thread && r.log) : [run];
        const files = runs.map(r => r.log).filter(f => f && fs.existsSync(f));
        if (!files.length) return { ok: false, error: 'Antigravity is starting…' };
        const mt = Math.max(...files.map(f => fs.statSync(f).mtimeMs)) + files.length;
        if (since && mt === since) return { ok: true, unchanged: true };
        const text = files.map(f => fs.readFileSync(f, 'utf8').slice(-TRANSCRIPT_TAIL)).join('\n');
        return { ok: true, mtime: mt, items: parseAgyLog(text) };
      }
      if (run.engine === 'claude') {              // Claude transcript: ~/.claude/projects/<folder>/<id>.jsonl
        if (!run.thread) return { ok: false, error: 'Claude is starting…' };
        if (!run.rollout || !fs.existsSync(run.rollout)) {
          const root = path.join(os.homedir(), '.claude', 'projects');
          for (const d of await fs.promises.readdir(root).catch(() => [])) { const f = path.join(root, d, run.thread + '.jsonl'); if (fs.existsSync(f)) { run.rollout = f; break; } }
        }
        if (!run.rollout) return { ok: false, error: 'Claude is starting…' };
        const st = await fs.promises.stat(run.rollout);
        if (since && st.mtimeMs === since) return { ok: true, unchanged: true };
        const len = Math.min(st.size, TRANSCRIPT_TAIL), buf = Buffer.alloc(len);
        const fh = await fs.promises.open(run.rollout, 'r');
        try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
        return { ok: true, mtime: st.mtimeMs, items: parseTranscript(buf.toString('utf8'), true) };
      }
      if (!run.thread) return { ok: false, error: 'Codex is starting…' };
      if (!run.rollout || !fs.existsSync(run.rollout)) run.rollout = await findRollout(run.thread);
      if (!run.rollout) return { ok: false, error: 'Codex is starting…' };
      const st = await fs.promises.stat(run.rollout);
      if (since && st.mtimeMs === since) return { ok: true, unchanged: true };
      const len = Math.min(st.size, TRANSCRIPT_TAIL), buf = Buffer.alloc(len);
      const fh = await fs.promises.open(run.rollout, 'r');
      try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
      return { ok: true, mtime: st.mtimeMs, items: parseCodexRollout(buf.toString('utf8')) };
    } catch { return { ok: false, error: 'Could not load the agent log.' }; }
  }
  const file = s && s.transcriptPath && (agentId ? `${agentDir(s)}/agent-${agentId}.jsonl` : s.transcriptPath);
  if (!file || !/\.jsonl$/i.test(file)) return { ok: false, error: 'No conversation yet.' };
  try {
    if (s.kind === 'ssh') {
      const r = await sshExec(s.host, `tail -c ${TRANSCRIPT_TAIL} -- ${shq(file)}`);
      return r.ok ? { ok: true, items: parseTranscript(r.out, !!agentId) } : { ok: false, error: 'Could not load the conversation from the server.' };
    }
    if (s.kind !== 'claude') return { ok: false, error: 'Preview is only for agent sessions.' };
    const st = await fs.promises.stat(file);
    if (since && st.mtimeMs === since) return { ok: true, unchanged: true };
    const len = Math.min(st.size, TRANSCRIPT_TAIL), buf = Buffer.alloc(len);
    const fh = await fs.promises.open(file, 'r');
    try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
    return { ok: true, mtime: st.mtimeMs, items: parseTranscript(buf.toString('utf8'), !!agentId) };
  } catch { return { ok: false, error: 'No conversation yet.' }; }
});
ipcMain.handle('ssh:hosts', () => sshHosts());
ipcMain.handle('ssh:dirs', async (_e, host) => {
  const r = await sshExec(host, 'cd ~ && for d in */; do [ -d "$d" ] && echo "~/${d%/}"; done 2>/dev/null | head -500');
  return r.ok ? { ok: true, dirs: ['~', ...r.out.split('\n').map(x => x.trim()).filter(Boolean)] } : { ok: false, error: r.err.trim().split('\n').pop() };
});
ipcMain.handle('paste:native', () => { if (win) win.webContents.paste(); });

ipcMain.handle('folders:candidates', () => {
  const seen = new Set(); const out = [];
  const recent = [...sessions.values()].filter(s => !isRemote(s)).sort((a, b) => b.createdAt - a.createdAt).map(baseDir);   // local only
  let work = [];
  try {
    work = fs.readdirSync(WORK_ROOT, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => path.join(WORK_ROOT, d.name));
  } catch { /* nothing */ }
  for (const p of [...recent, ...work]) {
    const k = p.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push({ path: p, recent: recent.includes(p) }); }
  }
  return out;
});
ipcMain.handle('folders:pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: WORK_ROOT });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('shell:openFolder', (_e, p) => shell.openPath(p));
ipcMain.handle('shell:openExternal', (_e, url) => {
  if (/^(https?|mailto):/i.test(String(url))) return shell.openExternal(url);
  // file: is deliberately not opened – a link in the output (even from a remote machine) could launch a program on click
});

// ------------------------------------------------------------------ window
function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 700, minHeight: 400, show: !SMOKE,
    backgroundColor: '#262624', title: 'Orch',
    icon: path.join(__dirname, '..', 'assets', IS_WIN ? 'icon.ico' : 'icon.png'),
    // macOS: the traffic lights sit in the sidebar header; Windows / Linux: window buttons drawn over the top bar
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#262624', symbolColor: '#c2c0b6', height: 40 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  // macOS needs an application menu: without the Edit menu Cmd+C / Cmd+V do not work and Cmd+Q does not quit
  Menu.setApplicationMenu(IS_MAC ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.platform === 'win32') {
    // the taskbar icon follows the AppUserModelID, not the window icon
    win.setAppDetails({
      appId: APP_ID, appIconPath: ICON, appIconIndex: 0,
      relaunchCommand: `"${EXE}"`, relaunchDisplayName: 'Orch',
    });
  }
  win.on('focus', () => win.flashFrame(false));
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
  });
  win.webContents.on('will-navigate', e => e.preventDefault());   // the window never navigates away from the app
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', e => {
    if (SMOKE || updating) return;                            // installing an update: sessions are restored after restart
    const running = [...ptys.keys()].length;
    if (running && dialog.showMessageBoxSync(win, {
      type: 'question', buttons: [tr('Close'), tr('Cancel')], defaultId: 1, cancelId: 1,
      message: tr('{n} session(s) running. Close anyway?', { n: running }),
      detail: tr('Sessions can be resumed next time (the conversations continue).'),
    }) === 1) e.preventDefault();
  });
}

const APP_ID = SMOKE ? 'orch.smoke' : PROFILE ? 'orch.profile' : 'orch.claude.sessions';   // the test must not touch the real app's shortcut
const ICON = unpacked(path.join(__dirname, '..', 'assets', 'icon.ico'));
if (IS_WIN) {
  app.setAppUserModelId(APP_ID);
  app.setToastActivatorCLSID('{7B0C5E0A-3F4D-4C1B-9A52-6E1D0F8C2B71}');
}
// installed build: Orch.exe from the installer; development: out/Orch/Orch.exe (scripts/brand.mjs) with its own name and icon
const PACKAGED = __dirname.includes('app.asar');
const EXE = PACKAGED ? process.execPath : path.join(__dirname, '..', 'out', 'Orch', 'Orch.exe');
let updating = false;

// Start menu shortcut with the same AppUserModelID => correct icon for the pinned app too
function ensureShortcut() {
  if (process.platform !== 'win32' || SMOKE || PROFILE || PACKAGED) return;   // for the installed build the installer creates the shortcut
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Orch.lnk');
  if (!fs.existsSync(EXE)) return;
  try {
    const cur = fs.existsSync(lnk) ? shell.readShortcutLink(lnk) : null;
    // Electron rewrites the shortcut itself on notifications (no args or icon) – that's fine, Orch.exe carries everything
    if (!cur || cur.target.toLowerCase() !== EXE.toLowerCase() || cur.args || cur.appUserModelId !== APP_ID) {
      shell.writeShortcutLink(lnk, cur ? 'replace' : 'create',
        { target: EXE, cwd: path.dirname(EXE), args: '', icon: EXE, iconIndex: 0, appUserModelId: APP_ID, description: 'Orch' });
    }
  } catch { /* ignore */ }
}
app.whenReady().then(async () => {
  load();
  loadLimits();
  writeHooksFile();
  await startHookServer();
  ensureShortcut();
  createWindow();
  require('./updater')({ app, ipcMain, send, beforeInstall: () => { updating = true; save(); } });
  if (SMOKE) require('./smoke')(win, { sessions, ptys, out: SMOKE, token: TOKEN, port: () => hookPort, sshCommand });
});
app.on('before-quit', () => { save(); for (const p of ptys.values()) { try { p.kill(); } catch { } } });
app.on('window-all-closed', () => app.quit());   // also on macOS: closing the window ends the sessions, so quit too
