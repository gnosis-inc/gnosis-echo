// 開発起動（npm run dev の前と、起動したアプリ自身）で、mac の Dock・Cmd+Tab に出る名前を gnosis-echo-dev にする。
// その名前は node_modules の Electron.app の Info.plist から出るので、そこを書き換える
// （app.setName では変わらない）。配布版は electron-builder が自分の Info.plist を作るので関係ない。
// 書き換えられなくても dev は止めない。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const NAME = 'gnosis-echo-dev';

if (process.platform === 'darwin') {
  try {
    const pkg = createRequire(import.meta.url).resolve('electron/package.json');
    const appDir = path.join(path.dirname(pkg), 'dist', 'Electron.app');
    const plist = path.join(appDir, 'Contents', 'Info.plist');
    const read = (key) => execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim();
    let current = '';
    try {
      current = read('CFBundleDisplayName');
    } catch {
      // 未設定
    }
    if (read('CFBundleName') !== NAME || current !== NAME) {
      execFileSync('plutil', ['-replace', 'CFBundleName', '-string', NAME, plist]);
      execFileSync('plutil', ['-replace', 'CFBundleDisplayName', '-string', NAME, plist]);
      // Launch Services が古い名前を覚えたままにならないよう、更新時刻を進めて登録し直す
      const now = new Date();
      fs.utimesSync(appDir, now, now);
      try {
        execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', appDir]);
      } catch {
        // 登録し直せなくても次の起動で拾われる
      }
    }
  } catch (err) {
    console.warn(`[dev-app-name] 開発用の名前にできませんでした: ${err instanceof Error ? err.message : err}`);
  }
}
