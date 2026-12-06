// Bridge from the sandbox (Codex, Antigravity) to Orch: the task is written to a spool folder in TEMP and Orch
// runs the foreign agent outside the sandbox (the Antigravity sandbox allows no network or reads outside the working folder).
// Orch copies this file to %TEMP%\orch\relay.js (the sandbox may read it there).
//   $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
//   @'
//   …task…
//   '@ | node relay.js --engine claude|codex|agy --desc "description" [--sandbox read-only] [--resume <thread>]
//   node relay.js --wait <request>
// Message to another session in the same folder (the reply is returned): … | node relay.js --peer "<session name>"
//   node relay.js --peers                 … list of sessions in the same folder
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def; };
const SPOOL = process.env.ORCH_SPOOL || path.join(os.tmpdir(), 'orch', 'spool');
const WAIT_S = Number(process.env.ORCH_AGENT_WAIT_S) || 540;
const SELF = __filename.replace(/\\/g, '/');
const { ORCH_TAB_ID: tab, ORCH_TOKEN: token } = process.env;

function fail(msg) { process.stderr.write('relay: ' + msg + '\n'); process.exit(2); }
if (!tab || !token) fail('not running inside Orch (missing ORCH_TAB_ID / ORCH_TOKEN)');

const waitId = opt('wait', '');
const peer = opt('peer', '');
if (argv.includes('--peers')) submit({ engine: 'peer', list: true, task: '' });
else if (waitId) {
  if (!/^[0-9a-f]{16}$/.test(waitId)) fail('invalid id for --wait');
  wait(waitId);
} else {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const task = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').trim();
    if (!task) fail('missing task (send it on stdin)');
    if (peer) return submit({ engine: 'peer', to: String(peer).slice(0, 120), task });
    const engine = opt('engine', '');
    if (!['claude', 'codex', 'agy'].includes(engine)) fail('--engine must be claude, codex or agy');
    const sandbox = opt('sandbox', 'workspace-write');
    if (!['read-only', 'workspace-write'].includes(sandbox)) fail('--sandbox must be read-only or workspace-write');
    const resume = opt('resume', '');
    if (resume && !/^[\w-]{8,80}$/.test(resume)) fail('invalid thread id for --resume');
    submit({ engine, sandbox, resume: resume || null, desc: String(opt('desc', '')).slice(0, 200), task });
  });
}

function submit(fields) {
  const id = crypto.randomBytes(8).toString('hex');
  fs.mkdirSync(SPOOL, { recursive: true });
  const req = { token, tab, cwd: process.cwd(), ...fields };
  fs.writeFileSync(path.join(SPOOL, id + '.tmp'), JSON.stringify(req));
  fs.renameSync(path.join(SPOOL, id + '.tmp'), path.join(SPOOL, id + '.req.json'));
  wait(id);
}

function wait(id) {
  const out = path.join(SPOOL, id + '.out.json'), t0 = Date.now();
  const tick = () => {
    let r = null;
    try { r = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { }
    if (r) {
      try { fs.unlinkSync(out); } catch { }
      process.stdout.write(String(r.out || ''));
      process.exit(r.code === 0 ? 0 : 1);
    }
    if (!fs.existsSync(path.join(SPOOL, id + '.req.json')) && !fs.existsSync(path.join(SPOOL, id + '.run')) && Date.now() - t0 > 15000) {
      fail('Orch did not pick up the request (is Orch running?)');
    }
    if ((Date.now() - t0) / 1000 > WAIT_S) {
      process.stdout.write(`AGENT_STILL_RUNNING (${id}). Keep waiting with:\nnode "${SELF}" --wait ${id}\n`);
      process.exit(0);
    }
    setTimeout(tick, 500);
  };
  tick();
}
