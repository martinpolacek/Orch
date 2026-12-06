// Automatické aktualizace z GitHub Releases (jen nainstalovaná verze z instalátoru).
// Nová verze se stáhne na pozadí; v sidebaru se pak nabídne „Restartovat a aktualizovat“.
// Při ukončení aplikace se stažená aktualizace nainstaluje i bez kliknutí.
module.exports = function updater({ app, ipcMain, send, beforeInstall }) {
  let state = null;
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:get', () => state);
  // vývojová verze (spuštěná ze zdrojáků) se neaktualizuje
  if (!__dirname.includes('app.asar') || process.env.ORCH_SMOKE) { ipcMain.handle('update:install', () => { }); return; }
  let autoUpdater;
  try { ({ autoUpdater } = require('electron-updater')); } catch { ipcMain.handle('update:install', () => { }); return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const pub = (s) => { state = s; send('update', s); };
  autoUpdater.on('update-available', (i) => pub({ status: 'downloading', version: i.version, pct: 0 }));
  autoUpdater.on('download-progress', (p) => pub({ status: 'downloading', version: state?.version, pct: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (i) => pub({ status: 'ready', version: i.version }));
  autoUpdater.on('error', () => { if (state?.status === 'downloading') pub(null); });   // offline apod. – zkusí se znovu později
  ipcMain.handle('update:install', () => {
    if (state?.status !== 'ready') return;
    beforeInstall();
    setImmediate(() => autoUpdater.quitAndInstall(true, true));   // tichá instalace, pak znovu spustit
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => { });
  setTimeout(check, 15000);
  setInterval(check, 3 * 3600e3);
};
