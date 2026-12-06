// Renders the logo and the README banner from SVG/HTML with Electron (crisp, no AI artefacts):
//   node_modules/electron/dist/electron.exe scripts/render-art.js
// Writes assets/icon-1024.png and assets/banner.png (1280x640); scripts/make-icons.py then builds icon.png and icon.ico.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const logo = fs.readFileSync(path.join(root, 'assets', 'logo.svg'), 'utf8');
const logoUrl = 'data:image/svg+xml;base64,' + Buffer.from(logo).toString('base64');

async function shot(html, width, height, file) {
  const win = new BrowserWindow({ width, height, show: false, frame: false, useContentSize: true, transparent: true, backgroundColor: '#00000000', webPreferences: { offscreen: true } });
  const tmp = path.join(require('os').tmpdir(), 'orch-art-' + file + '.html');   // a file: a data: URL fails for the second window
  fs.writeFileSync(tmp, html);
  await win.loadFile(tmp);
  await new Promise((r) => setTimeout(r, 600));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width, height });
  fs.writeFileSync(path.join(root, 'assets', file), img.toPNG());
  win.destroy(); fs.unlinkSync(tmp);
  console.log('wrote', file);
}

const iconHtml = (size) => `<html><body style="margin:0;background:transparent">
  <img src="${logoUrl}" style="width:${size}px;height:${size}px;display:block"></body></html>`;

const bannerHtml = `<html><head><style>
  body { margin:0; width:1280px; height:640px; overflow:hidden; font-family: "Segoe UI Variable Display", "Segoe UI", sans-serif;
    background: radial-gradient(ellipse 60% 70% at 32% 50%, #4a2e24 0%, #2a2522 45%, #1c1b1a 100%); color:#f3efe6; }
  .wrap { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; gap:56px; }
  img { width:260px; height:260px; filter: drop-shadow(0 18px 40px rgba(0,0,0,.45)); }
  h1 { margin:0; font: 400 150px/0.95 Georgia, "Times New Roman", serif; letter-spacing:-3px; }
  p { margin:18px 0 26px; font-size:36px; font-weight:500; color:#e9e4da; letter-spacing:.2px; }
  .pills { display:flex; gap:16px; }
  .pill { display:flex; align-items:center; gap:10px; padding:8px 20px; border:2px solid rgba(243,239,230,.55); border-radius:999px; font-size:26px; }
  .dot { width:14px; height:14px; border-radius:50%; }
</style></head><body><div class="wrap">
  <img src="${logoUrl}">
  <div>
    <h1>Orch</h1>
    <p>One window for all your coding agents</p>
    <div class="pills">
      <span class="pill"><span class="dot" style="background:#d97757"></span>Claude Code</span>
      <span class="pill"><span class="dot" style="background:#4fb38c"></span>Codex</span>
      <span class="pill"><span class="dot" style="background:#5b8def"></span>Antigravity</span>
    </div>
  </div>
</div></body></html>`;

app.disableHardwareAcceleration();
app.on('window-all-closed', () => { });   // closing the first window must not quit the app
app.whenReady().then(async () => {
  try {
  await shot(iconHtml(1024), 1024, 1024, 'icon-1024.png');
  await shot(bannerHtml, 1280, 640, 'banner.png');
  } catch (e) { console.error(e.message); }
  app.quit();
});
