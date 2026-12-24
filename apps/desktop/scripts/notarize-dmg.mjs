// release/ の dmg を公証して証明を添付する。electron-builder が公証するのは中のアプリだけで、dmg は署名だけで終わる。
// 添付で dmg の中身が変わるので、latest-mac.yml の sha512・size を合わせ直し、古くなった dmg の blockmap は消す（更新に使うのは zip）。
//
//   node apps/desktop/scripts/notarize-dmg.mjs [release フォルダ]
//
// 公証の環境変数（APPLE_API_* か APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID）が無ければ何もしない
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';

/** notarytool に渡す認証。揃っていなければ null */
export function notaryAuth(env) {
  if (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) return ['--key', env.APPLE_API_KEY, '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER];
  if (env.APPLE_ID && env.APPLE_APP_SPECIFIC_PASSWORD && env.APPLE_TEAM_ID) return ['--apple-id', env.APPLE_ID, '--password', env.APPLE_APP_SPECIFIC_PASSWORD, '--team-id', env.APPLE_TEAM_ID];
  return null;
}

/** latest-mac.yml の、このファイルの項目だけ sha512・size を今の中身に合わせる。トップの path / sha512 が指していれば合わせる */
export function refreshUpdateInfo(ymlText, fileName, data) {
  const info = YAML.parse(ymlText);
  const sha512 = crypto.createHash('sha512').update(data).digest('base64');
  for (const f of info.files ?? []) {
    if (f.url === fileName) Object.assign(f, { sha512, size: data.length });
  }
  if (info.path === fileName) info.sha512 = sha512;
  return YAML.stringify(info);
}

/** 元の例外はコマンドの引数（パスワードを含みうる）を持つので、外に出さず何の段かだけを知らせる */
function step(run, what, args) {
  try {
    run('xcrun', args);
  } catch {
    throw new Error(`[notarize-dmg] ${what}に失敗しました。上の xcrun の出力を見てください`);
  }
}

export function notarizeDmgs(dir, env = process.env, run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' })) {
  const auth = notaryAuth(env);
  if (!auth) {
    console.log('[notarize-dmg] 公証の環境変数が無いので飛ばします');
    return [];
  }
  const dmgs = fs.readdirSync(dir).filter((f) => f.endsWith('.dmg'));
  for (const name of dmgs) {
    const file = path.join(dir, name);
    console.log(`[notarize-dmg] ${name} を公証します（数分かかります）`);
    step(run, `${name} の公証`, ['notarytool', 'submit', file, ...auth, '--wait']);
    step(run, `${name} への証明の添付`, ['stapler', 'staple', file]);
    step(run, `${name} の証明の確認`, ['stapler', 'validate', file]);
    fs.rmSync(`${file}.blockmap`, { force: true });
    const yml = path.join(dir, 'latest-mac.yml');
    if (fs.existsSync(yml)) fs.writeFileSync(yml, refreshUpdateInfo(fs.readFileSync(yml, 'utf8'), name, fs.readFileSync(file)));
  }
  return dmgs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  notarizeDmgs(process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../release'));
}
