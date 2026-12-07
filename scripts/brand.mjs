// Creates out/Orch/Orch.exe: Electron with the Orch name and icon, which starts this app even WITHOUT arguments.
// Reason: on the first notification Electron (re)writes the Start menu shortcut based on the .exe name and drops
// its arguments and icon. With electron.exe this produced "Electron.lnk" and the taskbar showed the Electron icon.
// The other Electron files are hardlinks (no extra space); node_modules/electron is not modified.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rc from 'rcedit';

if (process.env.CI || process.env.ORCH_SKIP_BRAND || process.platform !== 'win32') { console.log('brand: skipped (CI or not Windows)'); process.exit(0); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'node_modules', 'electron', 'dist');
const out = path.join(root, 'out', 'Orch');

function link(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (/^(electron|Orch.*)\.exe$/i.test(e.name) || e.name === 'default_app.asar') continue;
    const a = path.join(src, e.name), b = path.join(dst, e.name);
    if (e.isDirectory()) { link(a, b); continue; }
    if (fs.existsSync(b)) continue;
    try { fs.linkSync(a, b); } catch { fs.copyFileSync(a, b); }
  }
}

link(dist, out);

const appDir = path.join(out, 'resources', 'app');
fs.mkdirSync(appDir, { recursive: true });
fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'orch', productName: 'Orch', version: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version, main: 'index.js' }, null, 1));
fs.writeFileSync(path.join(appDir, 'index.js'), `require(${JSON.stringify(path.join(root, 'src', 'main.js'))});\n`);

const tmp = path.join(out, 'Orch.new.exe');
fs.copyFileSync(path.join(dist, 'electron.exe'), tmp);
await (rc.rcedit || rc.default)(tmp, {
  icon: path.join(root, 'assets', 'icon.ico'),
  'version-string': { ProductName: 'Orch', FileDescription: 'Orch', InternalName: 'Orch', OriginalFilename: 'Orch.exe' },
});
fs.renameSync(tmp, path.join(out, 'Orch.exe'));
console.log('done:', path.join(out, 'Orch.exe'));
