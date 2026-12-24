// 版出しの判断（.github/workflows/release-cut.yml の resolve が流す）。Orca（stablyai/orca）の Cut Release に寄せた形:
//   - 毎日決まった時間に起き、まず「寝かせ終えた rc」を正式に上げ（promote）、次に main の最新の緑から新しい rc を作る（cut）
//   - rc は版の数字を持つ正式なビルド（署名・公証あり）だが、更新フィードは rc-mac.yml / rc.yml にだけ置く（先行版のチャネル）。
//     正式に上げるときは同じ配布物のまま latest*.yml を置く（作り直さないので、確かめたものがそのまま届く）
//   - 毎日の枠（日付）は「本来起きるはずだった時刻」で決める。GitHub の schedule は半日以上遅れて届くことがある（2026-12-15 は約 20 時間）ので、
//     届いた時刻で捨てずに、その cron の直近の時刻の日付を枠にする。同じ枠の 2 回目（予備の時刻・オーナーの Mac の launchd から起こした daily の回）は、
//     公開まで届いた Release の本文の [release-slot:<日付>] を見て何もしない（作りかけの draft は数えないので、落ちた日は予備の回がやり直す）
//   - main が赤い（Issue main-red が開いている・main の最新の CI が失敗）ときは cut しない
//
//   node scripts/release-cut.mjs resolve           GH_TOKEN・GITHUB_REPOSITORY と下の環境変数で判断し、GITHUB_OUTPUT に書く
//   node scripts/release-cut.mjs dev-plan          毎晩の開発版（.github/workflows/dev-build.yml）を作るか。main が前の開発版から進んでいれば版とタグを出す
//   node scripts/release-cut.mjs set-version 1.2.3 apps/desktop/package.json に版を差し込む（package.yml の Cut Release の回。main には書き戻さない）
//
// 環境変数: EVENT（schedule / workflow_dispatch）・KIND（auto / rc / promote）・BUMP（patch / minor / major）・VERSION（明示）・
//   DRY_RUN（true で判断だけ）・AUTO（vars.ECHO_AUTO_RELEASE: off / rc / on）・SOAK_HOURS（vars.ECHO_RC_SOAK_HOURS）・ACTOR
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** rc を正式に上げるまで寝かせる時間（オーナーの PC などで先に使う） */
export const DEFAULT_SOAK_HOURS = 20;
/** 数えるのはアプリの中身に触れた変更だけ（apps/desktop/src/main/app/source-policy.ts の APP_SOURCE_PATHS と同じ） */
export const APP_SOURCE_PATHS = ['apps/desktop', 'packages', 'package.json', 'package-lock.json', 'tsconfig.base.json'];
export const SLOT_MARK = (slot) => `[release-slot:${slot}]`;
export const RC_MARK = '<!-- echo:rc -->';
const STABLE_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

const jst = (date) => new Date(date.getTime() + 9 * 3600_000);
/** その時刻の日本時間の日付（YYYY-MM-DD）。1 日 1 回の枠の名前 */
export const slotOf = (date) => jst(date).toISOString().slice(0, 10);
/**
 * schedule の cron（"分 時 * * *"、UTC）が直近に起きるはずだった時刻（now 以前）。遅れて届いた回も、本来の日の枠として扱うため。
 * 毎日の形でない cron は now をそのまま使う
 */
export function scheduledAt(cron, now) {
  const m = /^(\d+)\s+(\d+)\s+\*\s+\*\s+\*$/.exec(String(cron ?? '').trim());
  if (!m) return now;
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Number(m[2]), Number(m[1])));
  if (at > now) at.setUTCDate(at.getUTCDate() - 1);
  return at;
}

/** 毎晩の開発版の版とタグ。版は次の patch の pre-release（0.2.6-dev.20261215）なので、正式の 0.2.6 より小さく 0.2.5 より大きい */
export function devBuild(tags, sha, date) {
  const day = slotOf(date).replaceAll('-', '');
  return { version: `${nextVersion(tags)}-dev.${day}`, tag: `dev-${day}-${sha.slice(0, 7)}` };
}

export function parseVersion(v) {
  const m = STABLE_TAG.exec(`v${String(v).replace(/^v/, '')}`);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** v1.2.3 の形のタグ（rc も正式も同じ形。版は一度使ったら使い回さない）の中で一番大きいもの */
export function highestVersion(tags) {
  return tags.map(parseVersion).filter(Boolean).sort(cmp).at(-1) ?? null;
}

/**
 * 使った版として数えるタグ。履歴を引き継がずに作り直したリポジトリ（docs/oss-publish.md の fresh）は Release が空なので、
 * 古い方で使った一番大きい版（変数 ECHO_VERSION_FLOOR）も数える。数えないと 0.0.1 から出し直し、配っている版より小さくなって自動更新が届かない
 */
export function usedTags(tags, floor = '') {
  return floor && parseVersion(floor) ? [...tags, `v${String(floor).replace(/^v/, '')}`] : tags;
}

/** 次の版。explicit があればそれを確かめて使う */
export function nextVersion(tags, bump = 'patch', explicit = '') {
  const top = highestVersion(tags) ?? [0, 0, 0];
  if (explicit) {
    const v = parseVersion(explicit);
    if (!v) throw new Error(`版の形が読めません: ${explicit}（1.2.3 の形）`);
    if (cmp(v, top) <= 0) throw new Error(`${explicit} は使った版 ${top.join('.')} 以下です。それより大きい版にしてください`);
    return v.join('.');
  }
  if (bump === 'major') return `${top[0] + 1}.0.0`;
  if (bump === 'minor') return `${top[0]}.${top[1] + 1}.0`;
  if (bump === 'patch') return `${top[0]}.${top[1]}.${top[2] + 1}`;
  throw new Error(`bump は patch / minor / major のどれかです: ${bump}`);
}

/** その枠（日付）の版出しがもう動いたか。Release の本文に印を残す（Orca の [rc-slot:…] と同じ） */
export const alreadyRan = (releases, slot) => releases.some((r) => !r.draft && (r.body ?? '').includes(SLOT_MARK(slot)));

/**
 * 正式に上げる rc。一番新しい rc（公開済みの pre-release で本文に RC_MARK）だけを見る（古い rc は新しい rc に置き換わった）。
 * 配っている版より新しく、寝かせ終えていること（force なら寝かせを待たない）
 */
export function pickPromotion(releases, live, now, { soakHours = DEFAULT_SOAK_HOURS, force = false } = {}) {
  const rcs = releases
    .filter((r) => !r.draft && r.prerelease && STABLE_TAG.test(r.tag_name) && (r.body ?? '').includes(RC_MARK))
    .sort((a, b) => cmp(parseVersion(a.tag_name), parseVersion(b.tag_name)));
  const rc = rcs.at(-1);
  if (!rc) return { tag: null, why: '正式に上げる rc がありません' };
  const liveV = live ? parseVersion(live) : null;
  if (liveV && cmp(parseVersion(rc.tag_name), liveV) <= 0) return { tag: null, why: `一番新しい rc ${rc.tag_name} は配っている ${live} より新しくありません` };
  const hours = (now.getTime() - Date.parse(rc.published_at)) / 3600_000;
  if (!force && !(hours >= soakHours)) return { tag: null, why: `${rc.tag_name} は出して ${hours.toFixed(1)} 時間です（${soakHours} 時間寝かせてから上げる）` };
  return { tag: rc.tag_name, sha: rc.target_commitish, why: `${rc.tag_name}（出して ${hours.toFixed(1)} 時間）を正式に上げます` };
}

/** 何をするか。schedule は ECHO_AUTO_RELEASE で止められる（off / 未設定 = 何もしない、rc = rc だけ、on = 上げる + rc） */
export function planActions({ event, kind = 'auto', auto = '' }) {
  if (event === 'schedule' || kind === 'daily') {
    const a = (auto || 'off').trim().toLowerCase();
    if (a === 'on') return { promote: true, cut: true };
    if (a === 'rc') return { promote: false, cut: true };
    return { promote: false, cut: false, why: `リポジトリ変数 ECHO_AUTO_RELEASE が ${auto ? `"${auto}"` : '未設定'} なので毎日の版出しは止めています（on / rc で動く）` };
  }
  if (kind === 'promote') return { promote: true, cut: false };
  if (kind === 'rc') return { promote: false, cut: true };
  if (kind === 'auto') return { promote: true, cut: true };
  throw new Error(`kind は auto / rc / promote のどれかです: ${kind}`);
}

/** 前の版から、アプリの中身に触れた変更があるか（compare API の files。300 件で打ち切られるので、そのときは「ある」） */
export function touchesApp(files) {
  if (files.length >= 300) return true;
  return files.some((f) => APP_SOURCE_PATHS.some((p) => f.filename === p || f.filename.startsWith(`${p}/`)));
}

// ---- ここから GitHub を読む ----
const repo = () => process.env.GITHUB_REPOSITORY;
const gh = (args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }));

/** Release の全部。--paginate は 1 ページごとの配列を並べて出すので、--slurp で配列の配列にしてから平らにする */
function allReleases() {
  return gh(['--paginate', '--slurp', `repos/${repo()}/releases?per_page=100`]).flat();
}

function approvers() {
  const owners = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../.github/CODEOWNERS'), 'utf8');
  const line = owners.split('\n').find((l) => /^\*\s+/.test(l)) ?? '';
  return line.split(/\s+/).slice(1).map((s) => s.replace(/^@/, '')).filter(Boolean);
}

async function liveStable(origin = 'https://gnosis-echo.com') {
  const { liveVersion } = await import('../apps/site/scripts/release-version-check.mjs');
  const res = await fetch(`${origin}/api/release`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${origin}/api/release が ${res.status}。配っている版が分からないので止めます`);
  return liveVersion(await res.json());
}

/** cut する commit: main の push で動いた CI のうち、終わった一番新しいもの。それが緑で、main-red の Issue が無いこと */
function mainGreen() {
  const red = gh([`repos/${repo()}/issues?state=open&labels=main-red&per_page=1`]);
  if (red.length) return { sha: null, why: `main の CI が赤い（#${red[0].number} が開いている）ので cut しません` };
  const runs = gh([`repos/${repo()}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=10`]).workflow_runs;
  const last = runs.find((r) => r.conclusion !== 'cancelled' && r.conclusion !== 'skipped');
  if (!last) return { sha: null, why: 'main の CI の結果が見つかりません' };
  if (last.conclusion !== 'success') return { sha: null, why: `main の最新の CI（${last.head_sha.slice(0, 7)}）が ${last.conclusion} なので cut しません: ${last.html_url}` };
  return { sha: last.head_sha, why: `main の最新の緑: ${last.head_sha.slice(0, 7)}（${last.html_url}）` };
}

async function resolve() {
  const env = process.env;
  const now = new Date(env.NOW ?? Date.now());
  const event = env.EVENT;
  const dryRun = env.DRY_RUN === 'true';
  const out = {};
  const say = (s) => console.log(s);
  // daily = オーナーの Mac の launchd が workflow_dispatch で起こす毎日の回（schedule の遅れに左右されない）。schedule と同じに扱う
  const daily = event === 'schedule' || env.KIND === 'daily';
  const slot = slotOf(event === 'schedule' ? scheduledAt(env.SCHEDULE, now) : now);
  out.slot = slot;

  if (event !== 'schedule' && !dryRun && !approvers().includes(env.ACTOR)) {
    throw new Error(`版出しは承認する人（${approvers().join(', ')}）だけが起こせます（起こした人: ${env.ACTOR}）。判断だけなら dry_run`);
  }
  const plan = planActions({ event, kind: env.KIND, auto: env.AUTO });
  if (plan.why) say(plan.why);
  const releases = allReleases();
  if (daily) {
    if (alreadyRan(releases, slot)) {
      say(`今日（${slot}）の版出しはもう動きました`);
      plan.promote = plan.cut = false;
    }
  }

  // ---- 正式に上げる ----
  if (plan.promote) {
    const live = await liveStable();
    const p = pickPromotion(releases, live, now, { soakHours: Number(env.SOAK_HOURS) || DEFAULT_SOAK_HOURS, force: !daily && env.KIND === 'promote' });
    say(`正式: ${p.why}（配っている版: ${live ?? 'なし'}）`);
    if (p.tag) out.promote_tag = p.tag;
  }

  // ---- rc を作る ----
  if (plan.cut) {
    const green = mainGreen();
    say(`cut: ${green.why}`);
    if (green.sha) {
      // 作りかけ（draft）は数えない: 版は次の回の Package が draft を作り直して使い、比べる基準は出し終えた版にする
      const versioned = releases.filter((r) => !r.draft && STABLE_TAG.test(r.tag_name));
      const last = versioned.sort((a, b) => cmp(parseVersion(a.tag_name), parseVersion(b.tag_name))).at(-1);
      let changed = true;
      if (last && !env.VERSION) {
        const diff = gh([`repos/${repo()}/compare/${last.target_commitish}...${green.sha}`]);
        changed = touchesApp(diff.files ?? []);
        if (!changed) say(`cut: ${last.tag_name} からアプリの中身に触れた変更が無いので作りません`);
      }
      if (changed) {
        out.version = nextVersion(usedTags(versioned.map((r) => r.tag_name), env.VERSION_FLOOR), env.BUMP || 'patch', env.VERSION || '');
        out.sha = green.sha;
        say(`cut: ${green.sha.slice(0, 7)} から ${out.version} の rc を作ります`);
      }
    }
  }

  if (dryRun) say('dry_run: 判断だけです（正式に上げる・タグ・R2 には何もしません）');
  if (env.GITHUB_OUTPUT) for (const [k, v] of Object.entries(out)) appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### Cut Release（${slot}）\n\n\`\`\`json\n${JSON.stringify(out, null, 2)}\n\`\`\`\n`);
  say(JSON.stringify(out));
}

/** 比べる基準にする前の開発版。作りかけで止まった回（mac・Windows・Linux の CLI がそろっていない）と、公開まで届かなかった draft は数えない（数えると次の夜に作り直さない） */
export function lastCompleteDev(releases) {
  const complete = (r) => ['.dmg', '.exe', '-linux-x64.tar.gz'].every((end) => (r.assets ?? []).some((a) => a.name.endsWith(end)));
  return releases.filter((r) => !r.draft && r.tag_name.startsWith('dev-') && complete(r)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
}

async function devPlan() {
  const env = process.env;
  const sha = gh([`repos/${repo()}/commits/main`]).sha;
  const releases = allReleases();
  const last = lastCompleteDev(releases);
  if (last && env.FORCE !== 'true') {
    const diff = gh([`repos/${repo()}/compare/${last.target_commitish}...${sha}`]);
    if (!touchesApp(diff.files ?? [])) {
      console.log(`main は前の開発版 ${last.tag_name} からアプリの中身を変えていないので作りません`);
      return;
    }
  }
  const out = { sha, ...devBuild(usedTags(releases.map((r) => r.tag_name), env.VERSION_FLOOR), sha, new Date()) };
  console.log(JSON.stringify(out));
  if (env.GITHUB_OUTPUT) for (const [k, v] of Object.entries(out)) appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`);
}

function setVersion(version) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`版の形が読めません: ${version}`);
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../apps/desktop/package.json');
  const text = readFileSync(file, 'utf8');
  const next = text.replace(/^(\s*"version":\s*")[^"]*(")/m, `$1${version}$2`);
  if (next === text && !text.includes(`"version": "${version}"`)) throw new Error(`${file} の version を書き換えられませんでした`);
  writeFileSync(file, next);
  console.log(`apps/desktop/package.json の version を ${version} にしました`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'set-version') {
    try {
      setVersion(process.argv[3] ?? '');
    } catch (e) {
      console.log(`::error::${e.message}`);
      process.exit(1);
    }
    process.exit(0);
  }
  if (cmd !== 'resolve' && cmd !== 'dev-plan') {
    console.error('使い方: node scripts/release-cut.mjs resolve | dev-plan | set-version <版>');
    process.exit(2);
  }
  (cmd === 'dev-plan' ? devPlan() : resolve()).catch((e) => {
    console.log(`::error::${e.message}`);
    process.exit(1);
  });
}
