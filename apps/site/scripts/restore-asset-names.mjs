// GitHub の Release から落とした配布物の名前を、更新フィード（latest*.yml）が書く名前に戻す（.github/workflows/package.yml の publish）。
//
//   node apps/site/scripts/restore-asset-names.mjs apps/desktop/release
//
// GitHub は添付するファイル名の空白を . に置き換える（`gnosis-echo Setup 0.1.0.exe` → `gnosis-echo.Setup.0.1.0.exe`）。
// latest.yml と自動更新は元の名前（と `<名前>.blockmap`）で取りに来るので、R2 に置く前に元へ戻す。
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 更新フィードが指すファイル名（url と path） */
export function feedNames(text) {
  const names = new Set();
  for (const m of text.matchAll(/^\s*(?:-\s+)?(?:url|path):\s*(.+?)\s*$/gm)) names.add(m[1].replace(/^['"]|['"]$/g, ''));
  return [...names];
}

/** GitHub が添付で付ける名前 */
export const mangled = (name) => name.replace(/ /g, '.');

/** dir の中の置き換えられた名前を元に戻す。戻した組を返す */
export function restoreNames(dir) {
  const renamed = [];
  for (const feed of readdirSync(dir).filter((n) => /^latest.*\.yml$/.test(n))) {
    for (const name of feedNames(readFileSync(path.join(dir, feed), 'utf8'))) {
      // portable（`<名前> <版>.exe`）は更新フィードに載らないが、Setup の名前から導ける（worker の derivedNames と同じ）
      const portable = / Setup .*\.exe$/i.test(name) ? [name.replace(/ Setup /i, ' ')] : [];
      for (const want of [name, `${name}.blockmap`, ...portable]) {
        const got = mangled(want);
        if (got === want || existsSync(path.join(dir, want)) || !existsSync(path.join(dir, got))) continue;
        renameSync(path.join(dir, got), path.join(dir, want));
        renamed.push([got, want]);
      }
    }
  }
  return renamed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(process.argv[2] ?? 'apps/desktop/release');
  for (const [from, to] of restoreNames(dir)) console.log(`[restore-asset-names] ${from} → ${to}`);
}
