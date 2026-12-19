// Codex and Antigravity as the main agent of a session (besides Claude), Orch settings, CLI status and the bridge for subagents.
// Session status is read from the terminal (Codex: OSC 7501 working/idle, both: OSC 9 notifications), transcripts from disk:
//   Codex       ~/.codex/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl
//   Antigravity ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

module.exports = function mains(ctx) {
  const { sessions, emit, saveSoon, attention, replaceLimits, ptys, DATA_DIR, TMP, TOKEN, AGENT_LOGS, EXT_AGENT,
    CLAUDE, CODEX, AGY, NODE, CODEX_SESSIONS, SMOKE } = ctx;
  const CONFIG = path.join(DATA_DIR, 'config.json');
  const SPOOL = path.join(TMP, 'spool');
  const RELAY = path.join(TMP, 'relay.js');
  const RELAY_FWD = RELAY.replace(/\\/g, '/');
  const AGY_HOME = path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const AGY_AGENTS = path.join(os.homedir(), '.gemini', 'config', 'agents');
  const ORCH_MARK = '# managed by Orch (rewritten when an Antigravity session starts)';
  const isOrchFile = (txt) => txt.includes(ORCH_MARK) || txt.includes('# spravuje Orch');   // older Czech marker
  const LABEL = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' };
  const EXE = { claude: CLAUDE, codex: CODEX, agy: AGY };
  const AGENT_TYPE = { claude: 'claude', codex: 'codex', agy: 'antigravity' };   // subagent name in the main CLI
  const SH = process.platform === 'win32' ? 'powershell' : 'bash';   // shell of Codex / Antigravity command tools

  // ---------------------------------------------------------------- settings
  let config = { main: 'claude', sub: { claude: true, codex: true, agy: true }, peers: false, lang: 'en' };   // messages between sessions: only when enabled
  try { const c = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); config = { main: LABEL[c.main] ? c.main : 'claude', sub: { ...config.sub, ...(c.sub || {}) }, peers: c.peers === true, lang: c.lang === 'cs' ? 'cs' : 'en' }; } catch { }
  function setConfig(c) {
    config = { main: LABEL[c?.main] ? c.main : config.main, sub: { claude: !!c?.sub?.claude, codex: !!c?.sub?.codex, agy: !!c?.sub?.agy }, peers: c?.peers === true, lang: c?.lang === 'cs' ? 'cs' : 'en' };
    if (ctx.onLang) ctx.onLang(config.lang);
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(CONFIG, JSON.stringify(config, null, 1), 'utf8');
    return config;
  }
  // subagents for the main CLI: enabled in settings, installed, not the main CLI itself
  const subsFor = (main) => ['claude', 'codex', 'agy'].filter((e) => e !== main && config.sub[e] && EXE[e] && fs.existsSync(EXE[e]));

  // ---------------------------------------------------------------- CLI status (installed / logged in)
  // an npm install provides codex.cmd: Node starts batch files only through cmd.exe (constant arguments only, nothing to escape)
  const viaCmd = (file, args) => (/\.(cmd|bat)$/i.test(file)
    ? [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `""${file}" ${args.join(' ')}"`], { windowsVerbatimArguments: true }] : [file, args, {}]);
  const run = (file, args, opts = {}) => new Promise((resolve) => {
    if (!file) return resolve({ ok: false, out: '' });
    const [exe, argv, extra] = viaCmd(file, args);
    execFile(exe, argv, { windowsHide: true, timeout: 30000, maxBuffer: 2e6, ...extra, ...opts }, (err, out, errOut) =>
      resolve({ ok: !err, out: String(out || '') + String(errOut || '') }));
  });
  let statusCache = null, statusAt = 0;
  async function cliStatus(force) {
    if (!force && statusCache && Date.now() - statusAt < 60000) return statusCache;
    const one = async (e) => {
      const exe = EXE[e];
      if (!exe || !fs.existsSync(exe)) return { installed: false };
      const v = await run(exe, ['--version']);
      const version = (v.out.match(/\d+\.\d+\.\d+/) || [''])[0];
      let logged = false, detail = '', left = null;
      if (e === 'claude') {
        const r = await run(exe, ['auth', 'status']);
        try { const j = JSON.parse(r.out.slice(r.out.indexOf('{'))); logged = !!j.loggedIn; detail = j.authMethod || ''; } catch { }
      } else if (e === 'codex') {
        const r = await run(exe, ['login', 'status']);
        logged = r.ok && /logged in/i.test(r.out); detail = (r.out.match(/using (\S+)/i) || ['', ''])[1];
      } else {
        const groups = await agyUsage();
        logged = !!groups;
        const week = (groups || []).flatMap((g) => g.buckets || []).find((b) => b.id === 'gemini-weekly');
        if (typeof week?.remaining_fraction === 'number') left = String(Math.round(100 * week.remaining_fraction));
      }
      return { installed: true, version, logged, detail, left, path: exe };
    };
    const [claude, codex, agy] = await Promise.all(['claude', 'codex', 'agy'].map(one));
    statusCache = { claude, codex, agy }; statusAt = Date.now();
    return statusCache;
  }

  // ---------------------------------------------------------------- account limits and models, as reported by the CLIs themselves
  // one short-lived `codex app-server`: { name: [method, params] } => { name: result | null }; null when it cannot be asked
  function codexRpc(calls, ms = 25000) {
    return new Promise((resolve) => {
      if (!CODEX || !fs.existsSync(CODEX)) return resolve(null);
      const [exe, argv, extra] = viaCmd(CODEX, ['app-server']);
      let child; try { child = spawn(exe, argv, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], ...extra }); } catch { return resolve(null); }
      const names = Object.keys(calls), res = {}; let buf = '', over = false;
      const finish = (v) => { if (over) return; over = true; clearTimeout(timer); try { child.stdin.end(); if (exe === CODEX) child.kill(); } catch { } resolve(v); };   // behind cmd.exe the server ends with its stdin
      const timer = setTimeout(() => finish(Object.keys(res).length ? res : null), ms);
      const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
      child.on('error', () => finish(null)); child.on('close', () => finish(Object.keys(res).length ? res : null));
      child.stdin.on('error', () => { });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c) => {
        buf += c; const lines = buf.split('\n'); buf = lines.pop();
        for (const l of lines) {
          let m; try { m = JSON.parse(l); } catch { continue; }
          if (m.method) continue;                                                 // notification / request from the server
          if (m.id === 0) { if (m.error) return finish(null); send({ method: 'initialized' }); names.forEach((n, i) => send({ id: i + 1, method: calls[n][0], params: calls[n][1] })); }
          else if (names[m.id - 1]) { res[names[m.id - 1]] = m.result || null; if (Object.keys(res).length === names.length) finish(res); }
        }
      });
      send({ id: 0, method: 'initialize', params: { clientInfo: { name: 'orch', version: '1' } } });
    });
  }
  // Codex: which windows an account has differs by plan and over time ("primary" may be the weekly one) => label by length
  let codexLimitsAt = 0;
  function codexLimits(windows, at) {
    if (at <= codexLimitsAt) return;
    codexLimitsAt = at;
    const label = (min) => (min >= 1440 ? `${Math.round(min / 1440)} d` : `${Math.round(min / 60)} h`);
    replaceLimits('codex_', windows.filter((w) => w && typeof w.pct === 'number' && w.min)
      .map((w) => ({ key: 'codex_' + String(w.min).padStart(6, '0'), pct: w.pct, reset: w.reset, label: 'Codex ' + label(w.min) })));
  }
  // Antigravity: two model groups (Gemini / Claude and GPT), each with a 5-hour and a weekly limit; null = not signed in
  async function agyUsage() {
    const r = await run(AGY, ['usage', '--json']);
    let groups; try { groups = JSON.parse(r.out.slice(r.out.indexOf('{'), r.out.lastIndexOf('}') + 1)).command.data.groups; } catch { }
    if (!r.ok || !Array.isArray(groups)) return null;
    replaceLimits('agy_', groups.flatMap((g) => (g.buckets || []).filter((b) => typeof b.remaining_fraction === 'number').map((b) => ({
      key: 'agy_' + b.id, pct: 100 * (1 - b.remaining_fraction), reset: b.reset_time,
      label: `Antigravity ${/^gemini/.test(b.id) ? '' : 'Claude/GPT '}${b.window === 'weekly' ? '7 d' : String(b.window || b.name).replace(/^(\d+)h$/, '$1 h')}` }))));
    return groups;
  }
  const limitsAt = {};
  async function refreshLimits(kind) {
    if (!EXE[kind] || Date.now() - (limitsAt[kind] || 0) < 60000) return;
    limitsAt[kind] = Date.now();
    if (kind === 'agy') return void await agyUsage();
    const r = (await codexRpc({ limits: ['account/rateLimits/read'] }))?.limits?.rateLimits;
    if (r) codexLimits([r.primary, r.secondary].map((w) => w && { pct: w.usedPercent, min: w.windowDurationMins, reset: w.resetsAt }), Date.now());
  }
  if (!SMOKE) {
    setTimeout(() => { refreshLimits('codex'); refreshLimits('agy'); }, 8000);
    setInterval(() => { for (const k of ['codex', 'agy']) if ([...sessions.values()].some((s) => s.kind === k && s.running)) refreshLimits(k); }, 5 * 60000);
  }

  // models for the menu: [{ id, label, efforts: [{ effort, id }], effort: default }]
  const modelCache = {};   // kind -> { at, list }
  const AGY_EFFORT = /-(none|low|medium|high|xhigh|max)$/;
  async function models(kind) {
    const c = modelCache[kind];
    if (c && Date.now() - c.at < 10 * 60000) return c.list;
    let list = [];
    if (kind === 'codex') {
      const r = await codexRpc({ models: ['model/list', {}] });
      list = (r?.models?.data || []).filter((m) => !m.hidden).map((m) => ({ id: m.model, label: m.displayName || m.model, effort: m.defaultReasoningEffort, isDefault: !!m.isDefault,
        efforts: (m.supportedReasoningEfforts || []).map((e) => ({ effort: e.reasoningEffort, id: m.model })) }));
    } else {
      const r = await run(AGY, ['models']);
      for (const l of r.ok ? r.out.split(/\r?\n/) : []) {                         // "gemini-4-neon-high<TAB>Gemini Neon (High)"
        const m = l.match(/^([\w.-]+)\t(.+)$/); if (!m) continue;
        const effort = (m[1].match(AGY_EFFORT) || [])[1], id = m[1].replace(AGY_EFFORT, '');
        if (!effort) { list.push({ id, label: m[2].trim(), efforts: [] }); continue; }
        let f = list.find((x) => x.id === id && x.efforts.length);
        if (!f) list.push(f = { id, label: m[2].replace(/\s*\([^)]*\)\s*$/, '').trim(), efforts: [] });
        f.efforts.push({ effort, id: m[1] });
      }
      const order = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
      for (const f of list) { f.efforts.sort((a, b) => order.indexOf(a.effort) - order.indexOf(b.effort)); f.effort = (f.efforts.find((e) => e.effort === 'high') || f.efforts[f.efforts.length - 1])?.effort; }
    }
    if (!list.length) return c ? c.list : [];
    modelCache[kind] = { at: Date.now(), list };
    return list;
  }
  const slug = (label) => String(label).toLowerCase().replace(/[()]/g, '').trim().replace(/[\s.]+/g, '-');
  // model id from a transcript / settings => what the top bar shows
  function modelInfo(kind, id, effort) {
    const list = modelCache[kind]?.list || [];
    if (kind === 'codex') return { modelId: id, effort: effort || '', model: list.find((m) => m.id === id)?.label || id.replace(/^gpt-/i, 'GPT-') };
    // settings.json holds the label, "Gemini Neon (High)", whose slug may differ from the id (gemini-4-neon-high)
    const base = id.replace(/-tiered/, ''), hit = (m, e) => e.id === base || `${slug(m.label)}-${e.effort}` === base;
    const f = list.find((m) => m.id === base || slug(m.label) === base || m.efforts.some((e) => hit(m, e)));
    if (f) return { modelId: f.id, effort: f.efforts.find((e) => hit(f, e))?.effort || '', model: f.label };
    return { modelId: base.replace(AGY_EFFORT, ''), effort: (base.match(AGY_EFFORT) || [])[1] || '', model: base.replace(AGY_EFFORT, '').split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') };
  }
  // before the first reply there is no transcript: show the model the CLI is configured to start with
  async function showModel(s) {
    const [, def] = await Promise.all([models(s.kind), s.transcriptPath ? null : defaultModel(s)]);
    if (s.transcriptPath) return refresh(s);
    if (!s.running || s.modelPick) return;
    const own = modelCache.codex?.list.find((m) => (def?.id ? m.id === def.id : m.isDefault));      // nothing configured => Codex's own default
    const info = s.kind === 'codex' ? (def?.id || own) && modelInfo('codex', def?.id || own.id, def?.effort || own?.effort) : def && modelInfo('agy', def.id);
    if (!info) return;
    s.stats = { ctx: null, cost: null, branch: '', ...s.stats, ...info }; emit(s);
  }
  async function defaultModel(s) {
    if (s.kind === 'codex') { const c = (await codexRpc({ config: ['config/read', { includeLayers: false, cwd: s.cwd }] }))?.config?.config; return c ? { id: c.model, effort: c.model_reasoning_effort } : null; }
    try { const m = JSON.parse(fs.readFileSync(path.join(AGY_HOME, 'settings.json'), 'utf8')).model; return m ? { id: slug(m) } : null; } catch { return null; }
  }
  // switched from the menu (the renderer saw the CLI confirm it); transcripts mention it only with the next message
  function picked(s, p) {
    s.modelPick = { modelId: String(p.modelId), model: String(p.model), effort: String(p.effort || ''), at: Date.now() };
    const { at, ...m } = s.modelPick;
    s.stats = { ctx: null, cost: null, branch: '', ...s.stats, ...m };
    emit(s); saveSoon();
  }

  // ---------------------------------------------------------------- bridge description (same for Codex and Antigravity)
  const bridgeDescription = (e) => `${{ claude: 'Anthropic Claude Code', codex: 'OpenAI Codex (GPT)', agy: 'Google Antigravity (Gemini)' }[e]} coding agent, `
    + `run by Orch outside this sandbox. Use it when the user asks for ${LABEL[e]} or a ${LABEL[e]} subagent. It does not see this conversation: `
    + 'give it a complete, self-contained task and say whether it may edit files (default) or must stay read-only. '
    + `Its reply ends with a ${LABEL[e]} thread id; to continue that conversation, run the agent again with the thread id in the task.`;
  const bridgeInstructions = (e) => `You are only a relay to ${LABEL[e]} (another coding agent). Never do the task yourself and never read, search or edit files.
${SH === 'bash' ? `1. Run exactly this with your command tool, putting the task you received VERBATIM between the markers:
node "${RELAY_FWD}" --engine ${e} --desc "<3-6 word summary of the task>" <<'AGENT_TASK'
<the task exactly as you received it>
AGENT_TASK` : `1. Run exactly this in PowerShell with your command tool, putting the task you received VERBATIM inside the here-string (the closing '@ must start its own line):
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
@'
<the task exactly as you received it>
'@ | node "${RELAY_FWD}" --engine ${e} --desc "<3-6 word summary of the task>"`}
Append --sandbox read-only when the task says read-only, no edits, review, analysis or question. Append --resume <thread id> when the task names a ${LABEL[e]} thread id to continue.
2. If the output contains AGENT_STILL_RUNNING, run the --wait command it prints and repeat until ${LABEL[e]} finishes. Never give up while it is running.
3. Return ${LABEL[e]}'s final output verbatim, including the thread id line. Do not summarize or add commentary.`;

  // "peer" agent: message to another session in the same folder (Orch delivers it and returns the reply)
  const peerDescription = 'Talks to another agent session (chat) open in Orch in the same folder. Use it when the user asks you to call, ask, '
    + 'message or consult another agent or conversation by its name (e.g. "zavolej agenta XY", "zeptej se XY"). Give it the exact session name and the full message; '
    + 'it delivers the message into that chat and returns that agent\'s reply. To find out which sessions exist, ask it to list them. '
    + 'To cancel a request (e.g. the user says stop), just stop this agent: Orch then interrupts the other session immediately, like pressing Ctrl+C there, '
    + 'and discards the message. Do NOT send a separate STOP message afterwards.';
  function peerInstructions(shell) {
    const ask = shell === 'bash'
      ? `node "${RELAY_FWD}" --peer "<session name>" <<'PEER_MSG'\n<the message exactly as you received it>\nPEER_MSG`
      : `$OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n@'\n<the message exactly as you received it>\n'@ | node "${RELAY_FWD}" --peer "<session name>"`;
    return `You are only a messenger between agent sessions in Orch. Never do the task yourself and never read, search or edit files.
- To list the sessions in this folder run: node "${RELAY_FWD}" --peers
- To deliver a message and get the reply, run exactly one command${shell === 'bash' ? ' with the Bash tool (set timeout 600000)' : ' (PowerShell; the closing \'@ must start its own line)'}:
${ask}
If the session name is unclear, list the sessions first and pick the one the request means.
If the output contains AGENT_STILL_RUNNING, run the --wait command it prints and repeat until the reply arrives. Never give up while it is running.
Return the reply verbatim, including the last line naming the session. Do not summarize.`;
  }
  // session names in the folder directly in the agent description => the main agent knows "zavolej 852" means another session
  function peerNote(s) {
    if (!s || !ctx.peerNames) return '';
    const n = ctx.peerNames(s);
    return ` This session is named „${s.name}“. Other sessions in this folder right now: ${n.length ? n.map((x) => '„' + x + '“').join(', ') : 'none'} (the list may change; the agent can list them again).`;
  }
  const peerAgent = (shell, s) => ({ description: peerDescription + peerNote(s), tools: ['Bash'], model: 'haiku', prompt: peerInstructions(shell) });

  // Codex: custom agents only for this session (-c agents.<name>.*), config in TEMP
  function codexAgentArgs(s) {
    const dir = path.join(TMP, 'codex-agents');
    const args = [];
    if (config.peers) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'peer.toml');
      fs.writeFileSync(file, `name = "peer"
description = ${JSON.stringify(peerDescription + peerNote(s))}
model_reasoning_effort = "low"
developer_instructions = '''
${peerInstructions(SH)}
'''
`, 'utf8');
      args.push('-c', `agents.peer.description=${JSON.stringify(peerDescription + peerNote(s))}`, '-c', `agents.peer.config_file=${JSON.stringify(file.replace(/\\/g, '/'))}`);
    }
    for (const e of subsFor('codex')) {
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${AGENT_TYPE[e]}.toml`);
      fs.writeFileSync(file, `name = "${AGENT_TYPE[e]}"\ndescription = ${JSON.stringify(bridgeDescription(e))}\nmodel_reasoning_effort = "low"\n`
        + `developer_instructions = '''\n${bridgeInstructions(e)}\n'''\n`, 'utf8');
      args.push('-c', `agents.${AGENT_TYPE[e]}.description=${JSON.stringify(bridgeDescription(e))}`,
        '-c', `agents.${AGENT_TYPE[e]}.config_file=${JSON.stringify(file.replace(/\\/g, '/'))}`);
    }
    return args;
  }
  // Antigravity takes custom agents only from files => ~/.gemini/config/agents/orch-<name>.md (marked, Orch rewrites / deletes them)
  function syncAgyAgents() {
    const want = new Set(subsFor('agy'));
    if (config.peers) want.add('peer');
    for (const e of ['claude', 'codex', 'peer']) {
      const file = path.join(AGY_AGENTS, `orch-${AGENT_TYPE[e] || e}.md`);
      let cur = null; try { cur = fs.readFileSync(file, 'utf8'); } catch { }
      if (cur !== null && !isOrchFile(cur)) continue;          // do not overwrite a foreign file with the same name
      if (!want.has(e)) { if (cur !== null) try { fs.unlinkSync(file); } catch { } continue; }
      const body = `---\nname: ${AGENT_TYPE[e] || e}\ndescription: ${JSON.stringify(e === 'peer' ? peerDescription : bridgeDescription(e))}\ntools: [run_command]\nmainAgent: false\nsubagent: true\nmodel: flash\n${ORCH_MARK}\n---\n# System Prompt\n${e === 'peer' ? peerInstructions(SH) : bridgeInstructions(e)}\nReport the final output to your caller exactly as you received it.\n`;
      if (cur !== body) { fs.mkdirSync(AGY_AGENTS, { recursive: true }); fs.writeFileSync(file, body, 'utf8'); }
    }
  }

  // ---------------------------------------------------------------- launch
  function command(s, fresh) {
    if (s.kind === 'codex') {
      const opts = ['--no-alt-screen', '-C', s.cwd, '-c', 'tui.notifications=true', '-c', 'tui.notification_method="osc9"',
        '-c', 'tui.notification_condition="always"', '-c', 'check_for_update_on_startup=false', ...codexAgentArgs(s)];
      const resume = !fresh && s.sessionId;
      if (fresh) { s.sessionId = null; s.transcriptPath = null; }
      return { file: CODEX, args: resume ? ['resume', s.sessionId, ...opts] : opts };
    }
    // the agent files are shared with the installed Orch => only the subagent test may rewrite them
    if (!SMOKE || process.env.ORCH_SMOKE_MAINS) try { syncAgyAgents(); } catch { }
    if (fresh) { s.sessionId = null; s.transcriptPath = null; }
    const args = ['--settings', JSON.stringify({ notifications: true })];
    if (s.sessionId) args.push('--conversation', s.sessionId);
    return { file: AGY, args };
  }
  function started(s) {
    s.spawnAt = Date.now(); s.lastOut = Date.now(); s.oscTail = '';
    if (s.kind === 'agy') s.status = 'idle';
    s.modelPick = null;
    if (s.sessionId && !s.transcriptPath) locate(s);
    showModel(s).catch(() => { }); refreshLimits(s.kind).catch(() => { });
  }

  // ---------------------------------------------------------------- status from the terminal
  function setStatus(s, status, message = '') {
    const prev = s.status;
    if (prev === status && (s.message || '') === message) return;
    s.status = status; s.message = message; s.updatedAt = Date.now();
    if (status !== prev && (status === 'waiting' || status === 'done')) attention(s, status);
    if (status === 'running') s.everPrompted = true;
    emit(s); saveSoon();
    if (status === 'done' || status === 'running') setTimeout(() => refresh(s), 1500);
    if (status === 'done') refreshLimits(s.kind).catch(() => { });
  }
  function onData(s, d) {
    s.lastOut = Date.now();
    const prevLen = (s.oscTail || '').length;                                     // a sequence may be split across chunks
    const text = (s.oscTail || '') + d;
    s.oscTail = text.slice(-300);
    for (const m of text.matchAll(/\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
      if (m.index + m[0].length <= prevLen) continue;                           // entirely in the previous chunk => already handled
      const [, code, body] = m;
      if (code === '7501' && s.kind === 'codex') {
        // Codex: working → done (end of turn); idle = quiet (start, Esc interrupt); any other state = waiting for the user
        const st = (body.match(/state=([\w-]+)/) || [])[1];
        if (st === 'working') setStatus(s, 'running');
        else if (st === 'done') setStatus(s, 'done');
        else if (st === 'idle') { if (s.status === 'running' || s.status === 'waiting') setStatus(s, 'idle'); }
        else if (st) setStatus(s, 'waiting', s.lastNote || '');
      } else if (code === '9' && !/^\d+;/.test(body)) {                        // OSC 9;4;… = progress (ConEmu), not a notification
        if (s.kind === 'codex') { s.lastNote = body.slice(0, 200); if (s.status === 'waiting') setStatus(s, 'waiting', s.lastNote); }
        else if (/ready for input/i.test(body)) setStatus(s, s.status === 'running' || s.status === 'waiting' ? 'done' : s.status);
        else setStatus(s, 'waiting', body.slice(0, 200));
      }
    }
  }
  function onInput(s, data) {
    if (s.kind === 'agy' && /\r/.test(data)) { s.inputAt = Date.now(); if (s.status !== 'running') setStatus(s, 'running'); }
    else if (s.kind === 'codex' && /\r/.test(data) && s.status === 'waiting') setStatus(s, 'running');
  }
  // Antigravity keeps redrawing while working (spinner); silence after Enter without a notification = nothing started
  setInterval(() => {
    for (const s of sessions.values()) {
      if (s.kind !== 'agy' || !s.running || s.status !== 'running') continue;
      if (Date.now() - (s.lastOut || 0) > 8000 && Date.now() - (s.inputAt || 0) > 8000) setStatus(s, 'idle');
    }
  }, 2000);

  // ---------------------------------------------------------------- transcript: locating and reading
  const claimed = (id, self) => [...sessions.values()].some((x) => x !== self && x.sessionId === id);
  async function locateCodex(s) {
    if (s.sessionId) { s.transcriptPath = await ctx.findRollout(s.sessionId); return; }
    const days = [0, 1].map((i) => { const d = new Date(Date.now() - i * 864e5); return path.join(CODEX_SESSIONS, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')); });
    const found = [];
    for (const dir of days) {
      let names = []; try { names = await fs.promises.readdir(dir); } catch { continue; }
      for (const n of names) {
        if (!n.startsWith('rollout-') || !n.endsWith('.jsonl')) continue;
        const f = path.join(dir, n);
        let st; try { st = await fs.promises.stat(f); } catch { continue; }
        if (st.mtimeMs < s.spawnAt - 5000) continue;
        let meta; try { const fh = await fs.promises.open(f, 'r'); const b = Buffer.alloc(65536); const { bytesRead } = await fh.read(b, 0, b.length, 0); await fh.close(); meta = JSON.parse(b.toString('utf8', 0, bytesRead).split('\n')[0]).payload; } catch { continue; }
        if (!meta || typeof meta.source !== 'string' || String(meta.cwd || '').toLowerCase() !== s.cwd.toLowerCase()) continue;
        if (Date.parse(meta.timestamp) < s.spawnAt - 5000 || claimed(meta.id, s)) continue;
        found.push({ id: meta.id, f, t: Date.parse(meta.timestamp) });
      }
    }
    found.sort((a, b) => a.t - b.t);
    if (found[0]) { s.sessionId = found[0].id; s.transcriptPath = found[0].f; emit(s); saveSoon(); }
  }
  // Antigravity: new conversation = oldest brain/<id> folder whose transcript starts with user input after the session started
  // (the CLI's conversation list is not limited to the folder and is sorted oldest first)
  async function locateAgy(s) {
    if (!s.sessionId) {
      const brain = path.join(AGY_HOME, 'brain');
      const taken = new Set([...sessions.values()].flatMap((x) => (x.extRuns || []).map((r) => r.thread)));
      let best = null;
      for (const id of await fs.promises.readdir(brain).catch(() => [])) {
        if (!/^[0-9a-f-]{36}$/.test(id) || taken.has(id) || claimed(id, s)) continue;
        const f = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl');
        let st; try { st = await fs.promises.stat(f); } catch { continue; }
        if (st.mtimeMs < s.spawnAt - 5000) continue;
        let first; try { const fh = await fs.promises.open(f, 'r'); const b = Buffer.alloc(32768); const { bytesRead } = await fh.read(b, 0, b.length, 0); await fh.close(); first = JSON.parse(b.toString('utf8', 0, bytesRead).split('\n')[0]); } catch { continue; }
        const t = Date.parse(first.created_at);
        if (!/^USER/.test(first.source || '') || !(t >= s.spawnAt - 5000)) continue;
        if (!best || t < best.t) best = { id, t };
      }
      if (best) s.sessionId = best.id;
    }
    if (s.sessionId) {
      const f = path.join(AGY_HOME, 'brain', s.sessionId, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(f)) { s.transcriptPath = f; emit(s); saveSoon(); }
    }
  }
  let locating = new Set();
  async function locate(s) {
    if (locating.has(s.id)) return; locating.add(s.id);
    try { await (s.kind === 'codex' ? locateCodex(s) : locateAgy(s)); } catch { } finally { locating.delete(s.id); }
  }
  async function tail(file, max = 400000) {
    const st = await fs.promises.stat(file);
    const len = Math.min(st.size, max), buf = Buffer.alloc(len);
    const fh = await fs.promises.open(file, 'r');
    try { await fh.read(buf, 0, len, st.size - len); } finally { await fh.close(); }
    return { text: buf.toString('utf8'), mtime: st.mtimeMs };
  }
  // stats and last prompt from the transcript (model, context, Codex limits)
  async function refresh(s) {
    if (!s.transcriptPath || !fs.existsSync(s.transcriptPath)) { await locate(s); if (!s.transcriptPath) return; }
    let text; try { ({ text } = await tail(s.transcriptPath)); } catch { return; }
    let prompt = '', model = null, modelAt = 0, userAt = 0, ctxPct = s.stats?.ctx ?? null;
    for (const line of text.split('\n')) {
      if (!line.startsWith('{')) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (s.kind === 'codex') {
        const p = d.payload || {};
        if (d.type === 'turn_context' && p.model) { model = { id: p.model, effort: p.effort }; modelAt = Date.parse(d.timestamp) || 0; }
        else if (p.type === 'thread_settings_applied' && p.thread_settings?.model) { const t = p.thread_settings; model = { id: t.model, effort: t.effort || t.reasoning_effort || model?.effort }; modelAt = Date.parse(d.timestamp) || 0; }
        else if (p.type === 'token_count') {
          const i = p.info, w = i?.model_context_window, u = i?.last_token_usage;
          if (w && u) ctxPct = Math.min(100, (100 * (u.input_tokens + (u.output_tokens || 0))) / w);
          const rl = p.rate_limits, at = Date.parse(d.timestamp) || 0;           // old records (a resumed conversation) say nothing about now
          if (rl && (!rl.limit_id || rl.limit_id === 'codex') && (rl.primary || rl.secondary) && at > Date.now() - 10 * 60000)
            codexLimits([rl.primary, rl.secondary].map((x) => x && { pct: x.used_percent, min: x.window_minutes, reset: x.resets_at }), at);
        } else if (p.type === 'item_completed' && p.item?.type === 'UserMessage') {
          prompt = (Array.isArray(p.item.content) ? p.item.content : []).map((x) => x?.text || '').join(' ');
        }
      } else {
        if (/^USER/.test(d.source || '') && d.content) { prompt = agyUserText(d.content); userAt = Date.parse(d.created_at) || 0; }
        if (d.type === 'PLANNER_RESPONSE' && d.model) { model = { id: String(d.model) }; modelAt = userAt; }
      }
    }
    if (s.modelPick && modelAt > s.modelPick.at) s.modelPick = null;      // superseded; must not return once the record leaves the tail
    const pick = s.modelPick, known = { model: s.stats?.model || '', modelId: s.stats?.modelId || '', effort: s.stats?.effort || '' };
    const stats = { ...(pick ? { model: pick.model, modelId: pick.modelId, effort: pick.effort } : model ? modelInfo(s.kind, model.id, model.effort) : known),
      ctx: ctxPct, cost: null, branch: s.stats?.branch || '' };
    prompt = prompt.trim().split(/\r?\n/)[0].slice(0, 300);
    const changed = JSON.stringify(stats) !== JSON.stringify(s.stats) || (prompt && prompt !== s.lastPrompt);
    s.stats = stats; if (prompt) s.lastPrompt = prompt;
    if (changed) { emit(s); saveSoon(); }
  }
  setInterval(() => {
    for (const s of sessions.values()) if ((s.kind === 'codex' || s.kind === 'agy') && s.running && (s.status === 'running' || !s.transcriptPath)) {
      if (s.status === 'running' || s.everPrompted) refresh(s);
    }
  }, 3000);

  // main conversation transcript for the Preview (without tools, as with Claude)
  const agyUserText = (c) => { c = String(c); const m = c.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/); return (m ? m[1] : c.replace(/<[^>]+>/g, ' ')).trim(); };
  function parseAgyTranscript(text) {
    const items = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('{')) continue;
      let d; try { d = JSON.parse(line); } catch { continue; }
      if (/^USER/.test(d.source || '') && d.content) items.push({ role: 'user', text: agyUserText(d.content).slice(0, 1500) });
      else if (d.type === 'PLANNER_RESPONSE' && d.content && String(d.content).trim()) items.push({ role: 'assistant', text: String(d.content).trim() });
    }
    return items.slice(-60);
  }
  async function transcript(s, since) {
    if (!s.transcriptPath || !fs.existsSync(s.transcriptPath)) await locate(s);
    if (!s.transcriptPath) return { ok: false, error: 'No conversation yet.' };
    const { text, mtime } = await tail(s.transcriptPath, 3e6);
    if (since && mtime === since) return { ok: true, unchanged: true };
    const items = s.kind === 'codex' ? ctx.parseCodexRollout(text).filter((i) => i.role !== 'tool').slice(-60) : parseAgyTranscript(text);
    return { ok: true, mtime, items };
  }

  // ---------------------------------------------------------------- bridge: Orch runs requests from the sandbox (relay.js)
  try { fs.mkdirSync(TMP, { recursive: true }); fs.copyFileSync(path.join(__dirname, 'relay.js'), RELAY); } catch { }
  const busy = new Set();
  setInterval(() => {
    let names = []; try { names = fs.readdirSync(SPOOL); } catch { return; }
    for (const n of names) {
      const m = n.match(/^([0-9a-f]{16})\.req\.json$/); if (!m || busy.has(m[1])) continue;
      const id = m[1], reqFile = path.join(SPOOL, n);
      let req; try { req = JSON.parse(fs.readFileSync(reqFile, 'utf8')); } catch { continue; }
      try { fs.unlinkSync(reqFile); } catch { continue; }
      const s = sessions.get(String(req.tab || ''));
      const answer = (code, out) => { try { fs.writeFileSync(path.join(SPOOL, id + '.out.tmp'), JSON.stringify({ code, out })); fs.renameSync(path.join(SPOOL, id + '.out.tmp'), path.join(SPOOL, id + '.out.json')); } catch { } try { fs.unlinkSync(path.join(SPOOL, id + '.run')); } catch { } };
      if (req.token !== TOKEN || !s || !s.running) { answer(2, 'Orch: invalid request (session not running or not authorized).\n'); continue; }
      if (req.engine === 'peer') {
        busy.add(id); try { fs.writeFileSync(path.join(SPOOL, id + '.run'), ''); } catch { }
        Promise.resolve(ctx.onPeer(req, s, (code, out) => { busy.delete(id); answer(code, out); })).catch((e) => { busy.delete(id); answer(1, 'Orch: ' + e.message + '\n'); });
        continue;
      }
      if (!subsFor(s.kind === 'ssh' ? 'claude' : s.kind).includes(req.engine)) { answer(2, `Orch: ${LABEL[req.engine] || req.engine} is not enabled as a subagent or not installed.\n`); continue; }
      let cwd = s.cwd; try { if (req.cwd && fs.statSync(req.cwd).isDirectory()) cwd = req.cwd; } catch { }
      const args = [EXT_AGENT, '--engine', req.engine, '--desc', String(req.desc || LABEL[req.engine]).slice(0, 200)];
      if (req.sandbox === 'read-only') args.push('--sandbox', 'read-only');
      if (req.resume && /^[\w-]{8,80}$/.test(req.resume)) args.push('--resume', req.resume);
      const env = { ...process.env, ORCH_TAB_ID: s.id, ORCH_PORT: String(ctx.hookPort()), ORCH_TOKEN: TOKEN, ORCH_AGENT_LOGS: AGENT_LOGS, ORCH_AGENT_WAIT_S: String(7 * 86400) };
      if (!NODE) env.ELECTRON_RUN_AS_NODE = '1';
      busy.add(id);
      try { fs.writeFileSync(path.join(SPOOL, id + '.run'), ''); } catch { }
      let out = '';
      const child = spawn(NODE || process.execPath, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { if (out.length < 2e5) out += c; });
      child.on('error', (e) => { out += e.message; });
      child.on('close', (code) => { busy.delete(id); answer(code, out); });
      child.stdin.end(String(req.task || ''));
    }
  }, 700);

  return { config: () => config, setConfig, cliStatus, models, picked, subsFor, peerAgent, command, started, onData, onInput, transcript, refresh, LABEL, isMainKind: (k) => k === 'codex' || k === 'agy' };
};
