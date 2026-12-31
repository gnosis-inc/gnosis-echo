// 試し走りのテストで起動する小さなアプリ（メモを足すだけ）
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 640, height: 480, webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  // 窓が見えなくなっているかを、テストが画面から読めるようにする
  ipcMain.handle('opacity', () => win.getOpacity());
  win.loadFile('index.html');
});
app.on('window-all-closed', () => app.quit());
