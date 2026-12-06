// Vytvoří out/Orch/Orch.exe: Electron s názvem a ikonou Orch, který spustí tuto aplikaci i BEZ argumentů.
// Důvod: Electron si při první notifikaci sám (pře)píše zástupce ve Start menu podle názvu .exe a zahodí z něj
// argumenty i ikonu. S electron.exe tak vznikal "Electron.lnk" a lišta ukazovala ikonu Electronu.
// Ostatní soubory Electronu jsou hardlinky (žádné místo navíc); node_modules/electron se nemění.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rc from 'rcedit';

if (process.env.CI || process.env.ORCH_SKIP_BRAND) { console.log('brand: skipped (CI)'); process.exit(0); }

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
