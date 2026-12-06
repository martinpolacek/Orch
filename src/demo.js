// Demo data for README screenshots and the animated GIF (ORCH_SMOKE=<dir> ORCH_SMOKE_DEMO=1).
// Fake sessions and terminal content only – no agent is started. Frames are written to <dir>/demo-*.png.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ESC = '\x1b[';
const c = {
  dim: (s) => `${ESC}2m${s}${ESC}0m`, bold: (s) => `${ESC}1m${s}${ESC}0m`,
  clay: (s) => `${ESC}38;2;217;119;87m${s}${ESC}0m`, green: (s) => `${ESC}38;2;120;190;140m${s}${ESC}0m`,
  blue: (s) => `${ESC}38;2;120;160;240m${s}${ESC}0m`, grey: (s) => `${ESC}38;2;150;148;140m${s}${ESC}0m`,
  amber: (s) => `${ESC}38;2;230;180;100m${s}${ESC}0m`, white: (s) => `${ESC}38;2;235;232;225m${s}${ESC}0m`,
};
const line = '─'.repeat(64);
const L = (...rows) => rows.join('\r\n') + '\r\n';

const TERM = {
  api: L(
    '',
    c.grey('> ') + c.white('Add rate limiting to the public API (100 req/min per key)'),
    c.white('  and cover it with tests.'),
    '',
    c.white('● ') + "I'll add a token-bucket limiter as middleware. Meanwhile",
    "  Codex writes the integration tests and Antigravity reviews",
    "  the API docs for the new limits.",
    '',
    c.green('● ') + c.bold('Read') + c.grey('(src/server.ts)'),
    c.grey('  ⎿  Read 142 lines'),
    '',
    c.green('● ') + c.bold('Update') + c.grey('(src/middleware/rateLimit.ts)'),
    c.grey('  ⎿  Added 48 lines'),
    '',
    c.green('● ') + c.bold('codex') + c.grey('(Write integration tests)'),
    c.grey('  ⎿  Backgrounded agent'),
    '',
    c.green('● ') + c.bold('antigravity') + c.grey('(Review the API docs)'),
    c.grey('  ⎿  Backgrounded agent'),
    '',
    c.clay('✻ ') + c.amber('Waiting for 2 background agents…') + c.grey('  (esc to interrupt)'),
    c.grey(line),
    c.grey('> '),
    c.grey(line),
    c.grey('  ⏵⏵ auto mode on'),
  ),
  shop: L(
    '',
    c.grey('> ') + c.white('The checkout fails on Safari, find out why and fix it.'),
    '',
    c.white('● ') + 'The payment form uses a date input that Safari formats',
    "  differently. I'll normalize the value before validation",
    "  and rebuild to check.",
    '',
    c.green('● ') + c.bold('Update') + c.grey('(src/checkout/PaymentForm.tsx)'),
    c.grey('  ⎿  Updated 6 lines'),
    '',
    c.clay('● ') + c.bold('Bash') + c.grey('(npm run build && npm test -- checkout)'),
    '',
    c.white(' Do you want to proceed?'),
    c.clay(' ❯ 1. Yes'),
    c.grey('   2. Yes, and don\'t ask again for npm'),
    c.grey('   3. No, and tell Claude what to do differently'),
  ),
  docs: L(
    '',
    c.grey('› ') + c.white('Update the install guide for the new CLI flags'),
    '',
    c.grey('• ') + 'Updated docs/install.md and docs/cli.md with --profile',
    '  and --no-color, added examples and a troubleshooting section.',
    '',
    c.grey('  Worked for 1m 12s'),
    '',
    c.grey('› ') + c.dim('Ask Codex to do anything'),
  ),
};

const PREVIEW = [
  { role: 'user', text: 'Add rate limiting to the public API (100 requests per minute per key) and cover it with tests.' },
  { role: 'assistant', text: [
    '## Rate limiting',
    '',
    'Each API key gets a **token bucket** with capacity $C = 100$ that refills continuously:',
    '',
    '$$ \\text{tokens}(t) = \\min\\left(C,\\; \\text{tokens}(t_0) + r\\,(t - t_0)\\right), \\qquad r = \\frac{100}{60\\,\\text{s}} $$',
    '',
    'A request is allowed when at least one token is left; otherwise the API returns `429 Too Many Requests`',
    'with a `Retry-After` header.',
    '',
    '| | before | after |',
    '|---|---|---|',
    '| burst of 500 requests | all served | 100 served, 400 rejected |',
    '| p99 latency | 41 ms | 43 ms |',
    '',
    '```ts',
    'app.use("/api", rateLimit({ capacity: 100, perMinute: 100 }));',
    '```',
    '',
    'Codex is writing the integration tests, Antigravity is reviewing the API docs.',
  ].join('\n') },
];

module.exports = async function demo(win, { sessions, ptys, out }) {
  const js = (code) => win.webContents.executeJavaScript(code);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => { await sleep(500); fs.writeFileSync(path.join(out, `demo-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  fs.mkdirSync(out, { recursive: true });

  // clean slate: drop whatever the test data folder contains
  for (const id of [...sessions.keys()]) { sessions.delete(id); win.webContents.send('session:removed', id); }
  await js(`orch.setLayout([])`);

  // conversation for the preview panel (Claude transcript format)
  const tx = path.join(os.tmpdir(), 'orch-demo-transcript.jsonl');
  fs.writeFileSync(tx, PREVIEW.map((m) => JSON.stringify({ type: m.role, message: { role: m.role, content: m.text } })).join('\n') + '\n');

  const now = Date.now(), min = 60000;
  const S = (o) => ({ cwd: 'C:\\Projects\\' + o.name, status: 'idle', running: true, createdAt: now - 3 * 3600e3, updatedAt: now - 2 * min, lastPrompt: '', message: '', title: '', attention: false, stats: null, agents: [], ...o });
  const list = [
    S({ id: 'd1', name: 'api-server', kind: 'claude', status: 'running', updatedAt: now - 20000, title: 'Rate limiting for the public API', transcriptPath: tx,
      stats: { model: 'Opus 5.5', ctx: 34, cost: 2.41, branch: 'feature/rate-limit' },
      agents: [
        { id: 'ag1', type: 'codex', desc: 'Write integration tests for the rate limiter', tool: 'command', started: now - 95000 },
        { id: 'ag2', type: 'antigravity', desc: 'Review the API docs for the new limits', tool: 'reading', started: now - 80000 },
      ] }),
    S({ id: 'd2', name: 'web-shop', kind: 'claude', status: 'waiting', updatedAt: now - 40000, title: 'Safari checkout bug', message: 'Claude needs your permission to use Bash',
      stats: { model: 'Sonnet 5.5', ctx: 18, cost: 0.62, branch: 'fix/safari-checkout' } }),
    S({ id: 'd3', name: 'docs-site', kind: 'codex', status: 'done', updatedAt: now - 4 * min, lastPrompt: 'Update the install guide for the new CLI flags', stats: { model: 'GPT-6.2 Sol', ctx: 12, cost: null, branch: 'main' } }),
    S({ id: 'd4', name: 'data-pipeline', kind: 'agy', status: 'running', updatedAt: now - 30000, lastOut: now + 1e9, inputAt: now + 1e9, lastPrompt: 'Migrate the nightly job to incremental loads', stats: { model: 'Gemini 4 Hydrogen High', ctx: null, cost: null, branch: '' } }),
    S({ id: 'd5', name: 'prod-01:infra', kind: 'ssh', host: 'prod-01', cwd: '~/infra', status: 'done', updatedAt: now - 11 * min, title: 'Rotate TLS certificates' }),
    S({ id: 'd6', name: 'landing-page', kind: 'claude', status: 'idle', running: false, updatedAt: now - 26 * 3600e3, lastPrompt: 'Make the hero section responsive' }),
    S({ id: 'd7', name: 'scratch', kind: 'shell', status: 'running', updatedAt: now - 6 * min }),
  ];
  for (const s of list) { const { agents, ...rest } = s; sessions.set(s.id, { ...rest, agents: new Map(agents.map((a) => [a.id, a])) }); }
  for (const s of list) win.webContents.send('session:update', s);
  await js(`orch.setLayout(['d1', 'd2', 'd3', 'd4', { group: 'gdemo', name: 'Servers', collapsed: false, items: ['d5'] }, 'd6', 'd7']).then(() => sidebar.load()).then(() => renderList())`);
  await sleep(500);

  // terminal contents
  for (const [id, text] of [['d1', TERM.api], ['d2', TERM.shop], ['d3', TERM.docs]]) {
    await js(`new Promise((r) => getTerm(${JSON.stringify(id)}).term.write(${JSON.stringify(text)}, r))`);
  }
  await js(`(() => { limits = { items: [ { key: 'five_hour', pct: 23 }, { key: 'seven_day', pct: 41 }, { key: 'codex_5h', pct: 8, label: 'Codex 5 h' }, { key: 'codex_7d', pct: 15, label: 'Codex 7 d' } ] }; renderLimits(); })()`);

  win.setSize(1600, 900); win.showInactive();
  await js(`document.documentElement.style.setProperty('--preview-w', '560px')`); await sleep(800);
  // 1) overview: Claude session with two subagents and the preview
  await js(`(() => { activate('d1'); if (!preview.isOpen()) preview.toggle(); })()`); await sleep(1500);
  await shot('1-overview');
  // 2) a session that waits for permission
  await js(`(() => { activate('d2'); if (preview.isOpen()) preview.toggle(); })()`); await sleep(900); await shot('2-waiting');
  // 3) a Codex session
  await js(`activate('d3')`); await sleep(900); await shot('3-codex');
  // 4) settings
  await js(`(async () => { activate('d1'); await openSettings(true); })()`);
  for (let i = 0; i < 60 && !(await js(`!!stStatus`)); i++) await sleep(500);
  await shot('4-settings');
  await js(`document.querySelector('#settings').hidden = true`);
  // 5) back to the overview with the subagent conversation in the preview
  await js(`(() => { activate('d1'); if (!preview.isOpen()) preview.toggle(); })()`); await sleep(1200); await shot('5-overview');
  return { frames: fs.readdirSync(out).filter((f) => f.startsWith('demo-')) };
};
