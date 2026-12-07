// Automatic updates from GitHub Releases (only the version installed by the installer).
// A new version is downloaded in the background; the sidebar then offers "Restart and update".
// On app quit the downloaded update is installed even without a click.
module.exports = function updater({ app, ipcMain, send, beforeInstall }) {
  let state = null;
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:get', () => state);
  // the dev version (run from source) is not updated
  if (!__dirname.includes('app.asar') || process.env.ORCH_SMOKE) { ipcMain.handle('update:install', () => { }); return; }
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { ipcMain.handle('update:install', () => { }); return; }
  // macOS: the app is not signed, and macOS installs updates only for signed apps => just offer the download page
  const manual = process.platform === 'darwin';
  autoUpdater.autoDownload = !manual;
  autoUpdater.autoInstallOnAppQuit = !manual;
  const pub = (s) => { state = s; send('update', s); };
  autoUpdater.on('update-available', (i) => pub(manual
    ? { status: 'available', version: i.version, url: `https://github.com/martinpolacek/Orch/releases/tag/v${i.version}` }
    : { status: 'downloading', version: i.version, pct: 0 }));
  autoUpdater.on('download-progress', (p) => pub({ status: 'downloading', version: state?.version, pct: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (i) => pub({ status: 'ready', version: i.version }));
  autoUpdater.on('error', () => { if (state?.status === 'downloading') pub(null); });   // offline etc. – retried later
  ipcMain.handle('update:install', () => {
    if (state?.status !== 'ready') return;
    beforeInstall();
    setImmediate(() => autoUpdater.quitAndInstall(true, true));   // silent install, then relaunch
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => { });
  setTimeout(check, 15000);
  setInterval(check, 3 * 3600e3);
};
