// Bridge between Claude and a foreign agent (OpenAI Codex, Google Antigravity). Called by the "codex" / "antigravity" subagent
// (see --agents in main.js) via the Bash tool, the task goes to stdin:
//   node ext-agent.js --engine codex|agy --desc "short description" [--sandbox read-only|workspace-write] [--model M] [--resume <thread>] <<'TASK'
//   …task…
//   TASK
//   node ext-agent.js --wait <run>          … keep waiting for a run that has not finished yet
// The agent runs as a separate process, so it may take longer than the time limit of a single Bash command:
// after WAIT_S seconds it prints AGENT_STILL_RUNNING and the command to keep waiting.
// In a session from Orch (ORCH_* variables) progress is reported to Orch => the agent is visible in the sidebar and in the Preview.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const SELF = __filename.replace(/\\/g, '/');
const WAIT_S = Number(process.env.ORCH_AGENT_WAIT_S) || 540;     // < 10 min limit of the Bash tool
const STATE = path.join(os.tmpdir(), 'orch-ext-agents');
// persistent logs (Antigravity has no readable transcript on disk) – Orch reads them for the Preview
const LOGS = process.env.ORCH_AGENT_LOGS || path.join(os.tmpdir(), 'orch-agent-logs');
const RUN_RE = /^(codex|agy|claude)-[0-9a-f]{8}$/;

function fail(msg) { process.stderr.write('ext-agent: ' + msg + '\n'); process.exit(2); }

const { ORCH_TAB_ID: tab, ORCH_PORT: port, ORCH_TOKEN: token } = process.env;
let queue = Promise.resolve();
function post(runId, event, payload) {
  if (!tab || !port) return queue;
  queue = queue.then(() => fetch(`http://127.0.0.1:${port}/hook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-orch-tab': tab, 'x-orch-token': token || '' },
    body: JSON.stringify({ event, payload: { agent_id: runId, ...payload } }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => { }));
  return queue;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function findExe(names, fallback) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const n of names) { const p = path.join(dir.replace(/^"|"$/g, ''), n); try { if (fs.statSync(p).isFile()) return p; } catch { } }
  }
  return fallback && fs.existsSync(fallback) ? fallback : null;
}
const win = process.platform === 'win32';

// ------------------------------------------------------------------ engines
const ENGINES = {
  // Claude as a Codex / Antigravity subagent: auto mode (a classifier approves safe actions), read-only = no file edits
  claude: {
    label: 'Claude',
    exe: () => findExe(win ? ['claude.exe'] : ['claude'], path.join(os.homedir(), '.local', 'bin', win ? 'claude.exe' : 'claude')),
    args({ sandbox, model, resume }) {
      const a = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto'];
      if (sandbox === 'read-only') a.push('--disallowedTools', 'Edit', 'Write', 'NotebookEdit');
      if (resume) a.push('--resume', resume);
      if (model) a.push('--model', model);
      return a;
    },
    stdin: (task) => task,
    env(env) {                                         // variables of the parent Claude session must not leak
      for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || /^CLAUDE_CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT|EXECPATH|SSE)/.test(k)) delete env[k];
      return env;
    },
    tool(e) {
      if (e.type !== 'assistant' || !Array.isArray(e.message?.content)) return '';
      const u = e.message.content.find((b) => b && b.type === 'tool_use'); if (!u) return '';
      const n = String(u.name || '');
      return n === 'Bash' || n === 'PowerShell' ? 'command' : /^(Edit|Write|NotebookEdit)$/.test(n) ? 'editing files'
        : /^(Read|Grep|Glob)$/.test(n) ? 'reading' : /^Web/.test(n) ? 'search' : n === 'Agent' ? 'agent' : n;
    },
    thread: (e) => (e.type === 'system' && e.subtype === 'init' ? e.session_id : ''),
    error: (e) => (e.type === 'result' && e.is_error ? String(e.result || e.subtype || 'error') : ''),
    result(e) {
      if (e.type !== 'result') return null;
      let text = String(e.result || '').trim();
      const denied = (e.permission_denials || []).map((d) => d.tool_name).filter(Boolean);
      if (denied.length) text += `\n\n(Claude was not allowed to use: ${[...new Set(denied)].join(', ')})`;
      return { ok: !e.is_error && e.subtype === 'success' && !!String(e.result || '').trim(), text: text.trim() };
    },
  },
  codex: {
    label: 'Codex',
    exe: () => findExe(win ? ['codex.exe'] : ['codex'], path.join(process.env.LOCALAPPDATA || '', 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')),
    args({ sandbox, model, resume, last }) {
      const a = ['exec', '-s', sandbox, '-C', process.cwd()];
      if (resume) a.push('resume', resume);
      a.push('--json', '--skip-git-repo-check', '-o', last);
      if (model) a.push('-m', model);
      a.push('-');                                       // task from stdin
      return a;
    },
    stdin: (task) => task,
    tool(e) {
      if (e.type !== 'item.started' || !e.item) return '';
      const t = e.item.type;
      return t === 'command_execution' ? 'command' : t === 'file_change' ? 'editing files' : t === 'mcp_tool_call' ? String(e.item.tool || 'tool') : t === 'web_search' ? 'search' : '';
    },
    thread: (e) => (e.type === 'thread.started' ? e.thread_id : ''),
    error: (e) => ((e.type === 'turn.failed' || e.type === 'error') ? String(e.error?.message || e.message || '') : ''),
    result: () => null,                                   // end = process exit + the -o file
  },
  agy: {
    label: 'Antigravity',
    exe: () => findExe(win ? ['agy.exe'] : ['agy'], path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe')),
    // read-only: default mode (risky commands are rejected in headless) + deny tools that write files
    // (plan mode ends without a reply); otherwise edits in the folder and commands in the sandbox
    args({ sandbox, model, resume }) {
      const a = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
      if (sandbox === 'read-only') {
        const deny = ['write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file', 'notebook_edit', 'delete_file']
          .flatMap((t) => [`${t}(*)`, `${t}(**)`]);
        a.push('--settings', JSON.stringify({ permissions: { deny } }));
      } else a.push('--sandbox', '--settings', JSON.stringify({ toolPermission: 'proceed-in-sandbox' }));
      if (resume) a.push('--conversation', resume);
      if (model) a.push('--model', model);
      return a;
    },
    stdin: (task) => JSON.stringify({ event: 'user', message: { content: task } }) + '\n',
    tool(e) {
      const u = e.event === 'step_update' && e.step_update;
      if (!u || u.step_type !== 'tool' || u.state !== 'ACTIVE') return '';
      const n = String(u.tool_name || '');
      return n === 'run_command' ? 'command' : /write|replace|edit|create|delete|move/.test(n) ? 'editing files'
        : /^(view_file|read_file|list_dir|grep|find)/.test(n) ? 'reading' : n.startsWith('browser_') ? 'browser' : /search/.test(n) ? 'search' : n;
    },
    thread: (e) => (e.event === 'init' ? e.conversation_id : ''),
    error: (e) => (e.event === 'result' && e.result?.error ? String(e.result.error.message || JSON.stringify(e.result.error)) : ''),
    result(e) {
      if (e.event !== 'result' || !e.result) return null;
      const r = e.result, denied = (r.denied_actions || []).map((d) => d.display_name || d.action).filter(Boolean);
      let text = String(r.response || '').trim();
      if (denied.length) text += `\n\n(Antigravity was not allowed to: ${[...new Set(denied)].join(', ')})`;
      return { ok: r.status === 'SUCCESS' && !!String(r.response || '').trim(), text: text.trim(), status: r.status };
    },
  },
};

// ------------------------------------------------------------------ start / wait
const waitId = opt('wait', '');
if (waitId) {
  if (!RUN_RE.test(waitId)) fail('invalid run id for --wait');
  let st; try { st = JSON.parse(fs.readFileSync(path.join(STATE, waitId + '.json'), 'utf8')); } catch { fail('run ' + waitId + ' does not exist (already finished?)'); }
  follow(waitId, st, null);
} else {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => start(Buffer.concat(chunks).toString('utf8').trim()));
}

function start(task) {
  const engine = opt('engine', 'codex');
  const E = ENGINES[engine];
  if (!E) fail('--engine must be claude, codex or agy');
  const desc = String(opt('desc', E.label)).slice(0, 200);
  const sandbox = opt('sandbox', 'workspace-write');
  const model = opt('model', '');
  const resume = opt('resume', '');
  if (!task) fail('missing task (send it on stdin)');
  if (!['read-only', 'workspace-write'].includes(sandbox)) fail('--sandbox must be read-only or workspace-write');
  if (resume && !/^[\w-]{8,80}$/.test(resume)) fail('invalid thread id for --resume');
  const exe = E.exe();
  if (!exe) fail(`${E.label} CLI not found`);

  const runId = engine + '-' + crypto.randomBytes(4).toString('hex');
  fs.mkdirSync(STATE, { recursive: true }); fs.mkdirSync(LOGS, { recursive: true });
  const log = path.join(LOGS, runId + '.jsonl'), last = path.join(STATE, runId + '.last.txt');
  fs.writeFileSync(log, JSON.stringify({ orch_task: task, engine, sandbox, at: Date.now() }) + '\n');
  const fd = fs.openSync(log, 'a');
  const env = E.env ? E.env({ ...process.env }) : process.env;
  const child = spawn(exe, E.args({ sandbox, model, resume, last }), { detached: true, stdio: ['pipe', fd, fd], windowsHide: true, cwd: process.cwd(), env });
  fs.closeSync(fd);
  child.on('error', (e) => { fs.appendFileSync(log, 'failed to start: ' + e.message + '\n'); });
  child.stdin.on('error', () => { });
  child.stdin.end(E.stdin(task));
  child.unref();
  const st = { engine, pid: child.pid, desc, thread: resume || null, log, last };
  fs.writeFileSync(path.join(STATE, runId + '.json'), JSON.stringify(st));
  post(runId, 'ExtStart', { engine, desc, sandbox, resume: resume || null, pid: child.pid, log });
  follow(runId, st, child);
}

function follow(runId, st, child) {
  const E = ENGINES[st.engine];
  let exited = false, code = null;
  if (child) child.on('exit', (c) => { exited = true; code = c; });
  let offset = 0, rest = '', thread = st.thread || '', errTail = [], lastTool = '', result = null, resultAt = 0;
  const t0 = Date.now();

  const read = () => {
    let buf;
    try {
      const size = fs.statSync(st.log).size;
      if (size <= offset) return;
      buf = Buffer.alloc(size - offset);
      const fh = fs.openSync(st.log, 'r'); fs.readSync(fh, buf, 0, buf.length, offset); fs.closeSync(fh);
      offset = size;
    } catch { return; }
    const lines = (rest + buf.toString('utf8')).split('\n'); rest = lines.pop();
    for (let line of lines) {
      line = line.trim(); if (!line) continue;
      let e = null; if (line.startsWith('{')) try { e = JSON.parse(line); } catch { }
      if (!e) { errTail.push(line); if (errTail.length > 15) errTail.shift(); continue; }
      if (e.orch_task !== undefined) continue;
      const th = E.thread(e);
      if (th && th !== thread) {
        thread = th; st.thread = th;
        try { fs.writeFileSync(path.join(STATE, runId + '.json'), JSON.stringify(st)); } catch { }
        post(runId, 'ExtThread', { thread_id: th });
      }
      const tool = E.tool(e);
      if (tool && tool !== lastTool) { lastTool = tool; post(runId, 'ExtTool', { tool }); }
      const err = E.error(e); if (err) errTail.push(err);
      const r = E.result(e); if (r) { result = r; resultAt = Date.now(); }
    }
  };

  const finish = async () => {
    let answer = '', ok = false;
    if (result) { answer = result.text; ok = result.ok; }
    else {
      try { answer = fs.readFileSync(st.last, 'utf8').trim(); } catch { }
      ok = !!answer && (code === null || code === 0);
    }
    await post(runId, 'ExtEnd', { ok, code, thread_id: thread || null });
    if (answer) process.stdout.write(answer + '\n');
    else process.stdout.write(`${E.label} finished without a reply${code !== null ? ` (exit code ${code})` : ''}.\n${errTail.join('\n')}\n`);
    if (thread) process.stdout.write(`\n[${E.label} thread id: ${thread} – to continue this ${E.label} conversation use --resume ${thread}]\n`);
    try { fs.unlinkSync(path.join(STATE, runId + '.json')); } catch { }
    try { fs.unlinkSync(st.last); } catch { }
    process.exit(ok ? 0 : 1);
  };

  const tick = async () => {
    read();
    const done = child ? exited : !alive(st.pid);
    if (done) { read(); return finish(); }
    // Antigravity sometimes does not exit after the result (known print-mode bug) => kill it ourselves after a moment
    if (result && Date.now() - resultAt > 3000) { try { process.kill(st.pid); } catch { } return finish(); }
    if ((Date.now() - t0) / 1000 > WAIT_S) {
      await queue;
      process.stdout.write(`AGENT_STILL_RUNNING (${runId}${lastTool ? ', now: ' + lastTool : ''}). Keep waiting with:\nnode "${SELF}" --wait ${runId}\n`);
      process.exit(0);
    }
    setTimeout(tick, 500);
  };
  tick();
}
