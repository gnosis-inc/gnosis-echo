// 公開した Release が決まりに合っているかを確かめる（.github/workflows/release-policy.yml。Orca の Release Policy に寄せた形）。
//
//   node scripts/release-policy.mjs <タグ>...      GH_TOKEN・GITHUB_REPOSITORY で読む。外れていれば ::error を出して 1 で終わる
//
// 決まり（docs/release.md「公開後の決まりの確認」）:
//   - 公開した Release のタグは v1.2.3（正式・rc）か ci-<名前>（CI のビルド）か dev-<日付>-<コミット>（毎晩の開発版）だけ
//   - ci- と dev- は pre-release（利用者向けの版に見せない）
//   - v の Release は配布物がそろっている（mac の dmg・zip、Windows の Setup.exe、両 OS の更新フィード、Linux の CLI）。名前の版がタグと同じ
//   - 正式（pre-release でない v）は、置く前の更新フィードの控え previous-feeds.tar.gz を持つ（戻すときに要る）
//   - v の pre-release は Cut Release の rc（本文に rc の印）だけ
//   - GitHub の Latest は、正式の中で一番大きい版
// 直しはしない（Release を勝手に下げると、配った版の案内とずれる）。外れていたら人が見る
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RC_MARK, parseVersion } from './release-cut.mjs';

const VERSION_TAG = /^v(\d+\.\d+\.\d+)$/;
const CI_TAG = /^(ci|dev)-[A-Za-z0-9._-]+$/;

/** そのバージョンの Release に要る配布物（GitHub は名前の空白を . にする） */
export function requiredAssets(version) {
  const list = [
    { what: 'mac の dmg', re: new RegExp(`-${version.replaceAll('.', '\\.')}-arm64\\.dmg$`) },
    { what: 'mac の zip（自動更新）', re: new RegExp(`-${version.replaceAll('.', '\\.')}-arm64-mac\\.zip$`) },
    { what: 'Windows の Setup.exe', re: new RegExp(`Setup\\.${version.replaceAll('.', '\\.')}\\.exe$`) },
    { what: 'mac の更新フィード', re: /^latest-mac\.yml$/ },
    { what: 'Windows の更新フィード', re: /^latest\.yml$/ },
  ];
  // Linux の CLI は 0.2.3 から一緒に出している
  const [x, y, z] = parseVersion(version);
  if (x > 0 || y > 2 || (y === 2 && z >= 3)) list.push(
    { what: 'Linux の CLI', re: new RegExp(`^gnosis-echo-cli-${version.replaceAll('.', '\\.')}-linux-x64\\.tar\\.gz$`) },
    { what: 'Linux の CLI の sha256', re: new RegExp(`^gnosis-echo-cli-${version.replaceAll('.', '\\.')}-linux-x64\\.tar\\.gz\\.sha256$`) },
  );
  return list;
}

/** 1 つの Release の外れ。latestTag は GitHub が Latest にしている Release のタグ、stableTags は公開済みの正式のタグ */
export function violations(release, { latestTag = null, stableTags = [] } = {}) {
  const tag = release.tag_name;
  const out = [];
  if (release.draft) return out;
  if (CI_TAG.test(tag)) {
    if (!release.prerelease) out.push(`${tag} は CI のビルドなのに pre-release ではありません`);
    return out;
  }
  const m = VERSION_TAG.exec(tag);
  if (!m) return [`${tag} は決まったタグの形（v1.2.3・ci-<名前>・dev-<日付>-<コミット>）ではありません`];
  const version = m[1];
  const names = (release.assets ?? []).map((a) => a.name);
  for (const r of requiredAssets(version)) if (!names.some((n) => r.re.test(n))) out.push(`${tag} に ${r.what} がありません`);
  const stray = names.filter((n) => /\d+\.\d+\.\d+/.test(n) && !n.includes(version));
  if (stray.length) out.push(`${tag} に別の版のファイルがあります: ${stray.join(', ')}`);
  if (release.prerelease) {
    if (!(release.body ?? '').includes(RC_MARK)) out.push(`${tag} は pre-release ですが Cut Release の rc ではありません（正式なら pre-release を外す）`);
  } else {
    if (!names.includes('previous-feeds.tar.gz')) out.push(`${tag} に置く前の更新フィードの控え previous-feeds.tar.gz がありません（戻せない）`);
  }
  const top = stableTags.map(parseVersion).filter(Boolean).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).at(-1);
  if (latestTag && top && latestTag !== `v${top.join('.')}`) out.push(`GitHub の Latest が ${latestTag} です。正式の一番大きい版 v${top.join('.')} にしてください`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.env.GITHUB_REPOSITORY;
  const gh = (args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  const tags = process.argv.slice(2).filter(Boolean);
  const all = gh(['--paginate', '--slurp', `repos/${repo}/releases?per_page=100`]).flat();
  const stableTags = all.filter((r) => !r.draft && !r.prerelease && VERSION_TAG.test(r.tag_name)).map((r) => r.tag_name);
  let latestTag = null;
  try {
    latestTag = gh([`repos/${repo}/releases/latest`]).tag_name;
  } catch {
    // 正式がまだ無い
  }
  let bad = 0;
  for (const tag of tags) {
    const release = all.find((r) => r.tag_name === tag);
    if (!release) {
      console.log(`${tag}: Release がありません（消された）`);
      continue;
    }
    const v = violations(release, { latestTag, stableTags });
    for (const line of v) console.log(`::error::${line}`);
    if (!v.length) console.log(`${tag}: 決まりどおりです`);
    bad += v.length;
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${tag}: ${v.length ? v.join(' / ') : 'OK'}\n`);
  }
  process.exit(bad ? 1 : 0);
}
