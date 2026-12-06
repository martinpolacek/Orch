// CI: release version = major.minor from package.json + workflow run number (node scripts/set-version.mjs <number>)
import fs from 'node:fs';

const build = Number(process.argv[2]);
if (!Number.isInteger(build) || build < 0) { console.error('missing build number'); process.exit(1); }
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const [major, minor] = pkg.version.split('.');
pkg.version = `${major}.${minor}.${build}`;
fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
console.log('version', pkg.version);
