// Quick start-up test on the current OS (also used by the release workflow before packaging):
// the app starts, a terminal session runs a command, git worktrees are created and removed.
//   node scripts/ci-smoke.mjs        (Linux CI: xvfb-run node scripts/ci-smoke.mjs)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');                 // path to the Electron binary
const out = process.env.ORCH_CI_OUT || path.join(os.tmpdir(), 'orch-ci-smoke');   // result.json + screenshots
fs.rmSync(out, { recursive: true, force: true });

const args = ['.'];
if (process.platform === 'linux') args.push('--no-sandbox');   // CI containers have no setuid chrome-sandbox
const r = spawnSync(electron, args, {
  stdio: 'inherit', timeout: 180000,
  env: { ...process.env, ORCH_SMOKE: out, ORCH_SMOKE_PLATFORM: '1', ORCH_SMOKE_WORKTREE: '1' },
});
if (r.error) { console.error(r.error); process.exit(1); }

const res = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8'));
const p = res.platform || {}, w = res.worktree || {};
const checks = {
  'finished': /worktree done/.test(res.error || ''),
  'terminal runs a command': p.echo === true,
  'session running': p.running === true,
  'platform class': p.platformClass === 'plat-' + process.platform,
  'worktree created': !!(w.a && w.a.worktree && w.b && w.b.worktree),
  'worktree in subfolder': !!(w.a && /[\\/]src$/.test(w.a.cwd)),
  'not a repo => error': !!(w.notRepo && w.notRepo.error),
  'clean worktree removed': w.removeClean === true && w.cleanGone === true,
  'dirty worktree kept': w.removeDirty === false && w.dirtyStillThere === true,
  'no renderer errors': !(res.console || []).some((l) => /^error/.test(l)),   // warnings (e.g. a slow task on a CI machine) are fine
};
let ok = true;
for (const [name, pass] of Object.entries(checks)) { console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}`); ok &&= pass; }
if (!ok) console.log(JSON.stringify({ error: res.error, platform: p, console: res.console }, null, 1));
process.exit(ok ? 0 : 1);
