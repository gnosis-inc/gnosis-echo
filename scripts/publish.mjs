// OSS 公開の当日のスイッチ（docs/oss-publish.md）。公開の日にやることを 1 本にまとめ、前もって試せるようにする。
//
//   node scripts/publish.mjs status                       今の状態（公開か・Discussions・Ruleset・Actions の承認制・脆弱性の報告口）
//   node scripts/publish.mjs check [--words a,b] [--domains x.y]
//                                                         公開前の検査（読むだけ）。履歴・Issue・PR・ブランチ名に出してはいけない語が無いか、
//                                                         秘密が無いか（gitleaks）、作者のメールが個人のものでないか。見つかれば 1 で終わる
//   node scripts/publish.mjs discussions                  Discussions を開く（private のままでもできる）
//   node scripts/publish.mjs public --yes                 リポジトリを public にする（戻せない。履歴・Issue・PR・ブランチが全部見える）
//   node scripts/publish.mjs ruleset [--dry-run]          main と v* タグの Ruleset を作る・更新する（Free プランでは public にしてからでないと 403）
//   node scripts/publish.mjs settings                     初回の貢献者の Actions を承認制に、Actions の PR 承認を off、脆弱性の非公開報告・secret scanning・Web 編集の sign-off を on
//   node scripts/publish.mjs verify                       ci.yml を 1 回手で回して結果を待ち、main に効いている rules を出す
//   node scripts/publish.mjs fresh [--to o/n] [--history o/n] --words-file f [--yes]
//                                                         履歴を引き継がない新しいリポジトリを作る（方針 A）。古い方の main の木だけで親の無いコミットを作って検査し、
//                                                         --yes なら非公開で空の --to に push し、変数・Environment・ラベル・版の下限を写す
//   node scripts/publish.mjs all --yes [--words …]        check → discussions → public → ruleset → settings（check で見つかれば public にしない）
//
// 出してはいけない語（顧客の名前など）はリポジトリに書かず、--words か環境変数 PUBLISH_DENY_WORDS で手元から渡す。
// GitHub の操作は gh（admin の権限が要る）。Ruleset の bypass は admin ロールに PR 経由でだけ付ける（直接の push は admin もできない）ので、
// 本人と本人のアカウントで動くエージェントは今までどおり `npm run review -- <PR> --merge` で入れられ、外の PR だけが
// CI（result）・DCO（signoff）・CODEOWNERS の承認を通る。fork の PR は ci.yml を書き換えて result を緑にできるので、.github/ を
// 持つ CODEOWNERS の承認を必須にし、承認後に push されたら承認を消す。
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** GitHub Actions の App ID。required check をこの App からの報告に限る（他の App が同じ名前で緑にできないように） */
export const GITHUB_ACTIONS_APP_ID = 15368;
/** リポジトリの admin ロール（Ruleset の bypass_actors に使う） */
export const ADMIN_ROLE_ID = 5;
export const RULESET_NAME = 'main';
export const TAG_RULESET_NAME = 'release tags';
/** package.yml が署名の秘密を使って動くタグ。作れるのは admin だけにする */
export const RELEASE_TAG_PATTERN = 'refs/tags/v*';
/** 必須にするチェック: ci.yml の result（全部の結果の集約）と dco.yml の signoff（fork の PR だけ動き、それ以外は skipped = 成功扱い） */
export const REQUIRED_CHECKS = ['result', 'signoff'];

export function parseList(s) {
  return String(s ?? '')
    .split(/[,\s]+/)
    .map((w) => w.trim())
    .filter(Boolean);
}

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const opts = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--yes' || a === '--dry-run') opts[a.slice(2)] = true;
    else if (['--words', '--words-file', '--domains', '--to', '--history', '--author'].includes(a)) opts[a.slice(2)] = rest[++i] ?? '';
    else if (a.startsWith('--')) throw new Error(`知らないオプション: ${a}`);
    else opts._.push(a);
  }
  return { cmd, opts };
}

/**
 * 出してはいけない語の一覧。語句（「foo bar」など）は空白で分けずにそのまま探すので、区切りはカンマと改行だけ。
 * ファイルは 1 行 1 語、# で始まる行と空行は飛ばす
 */
export function parseWords(s) {
  return String(s ?? '')
    .split(/[,\n]/)
    .map((w) => w.trim())
    .filter((w) => w && !w.startsWith('#'));
}

function wordsFrom(opts) {
  const fromFile = opts['words-file'] ? parseWords(readFileSync(opts['words-file'].replace(/^~(?=\/)/, os.homedir()), 'utf8')) : [];
  return [...new Set([...fromFile, ...parseWords(opts.words ?? process.env.PUBLISH_DENY_WORDS)])];
}

/** Ruleset の bypass: admin ロール。PR 経由でだけ（直接の push・force push・タグの作成は admin もしない） */
const ADMIN_BYPASS = [{ actor_id: ADMIN_ROLE_ID, actor_type: 'RepositoryRole', bypass_mode: 'pull_request' }];

/**
 * main への Ruleset。issue #559: push 禁止・PR 必須・result を必須・外の PR は承認 1。本人（admin）は PR 経由で bypass。
 * fork の PR は ci.yml・dco.yml を書き換えて result・signoff を緑にできるので、.github/ を持つ CODEOWNERS の承認を必須にし、
 * 承認の後に push されたら承認を消す（security 担当の指摘）
 */
export function rulesetPayload({ checks = REQUIRED_CHECKS, approvals = 1 } = {}) {
  return {
    name: RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    bypass_actors: ADMIN_BYPASS,
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      {
        type: 'pull_request',
        parameters: {
          required_approving_review_count: approvals,
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: true,
          require_last_push_approval: true,
          required_review_thread_resolution: false,
          // マージの形は未決（Notion 未決 3）なので今は絞らない
          allowed_merge_methods: ['merge', 'squash', 'rebase'],
        },
      },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: false,
          do_not_enforce_on_create: false,
          required_status_checks: checks.map((context) => ({ context, integration_id: GITHUB_ACTIONS_APP_ID })),
        },
      },
    ],
  };
}

/** v* タグの Ruleset: 作る・消す・動かすのは admin だけ（public では write の人が誰でもタグを打って package.yml に署名の秘密を使わせられる） */
export function tagRulesetPayload() {
  return {
    name: TAG_RULESET_NAME,
    target: 'tag',
    enforcement: 'active',
    bypass_actors: [{ actor_id: ADMIN_ROLE_ID, actor_type: 'RepositoryRole', bypass_mode: 'always' }],
    conditions: { ref_name: { include: [RELEASE_TAG_PATTERN], exclude: [] } },
    rules: [{ type: 'creation' }, { type: 'update' }, { type: 'deletion' }, { type: 'non_fast_forward' }],
  };
}

/** 語が文章に含まれるか（正規表現でなく、そのままの文字で。大文字小文字は見ない） */
export function maskWords(text, words) {
  return words.reduce((s, w) => s.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '***'), String(text));
}

export function containsWord(text, word) {
  return String(text ?? '').toLowerCase().includes(word.toLowerCase());
}

/**
 * 過去の中身に語が出入りしたコミットを探す git log の引数。
 * -S は既定ではマージのコミットの差分を見ない。衝突の解消などマージのときだけ入った語も拾うため、親ごとの差分を見る
 */
export function pastContentArgs(word) {
  return ['log', '--all', '--diff-merges=separate', '--no-patch', '--pickaxe-regex', '--regexp-ignore-case', `-S${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, '--format=%h'];
}

/**
 * 作者のメールのうち、公開して困りそうなものを出す。
 * GitHub の noreply、noreply@…（AI の Co-authored-by など）、許した組織のドメインは平気。それ以外（個人のメール・PC のホスト名）は印を付ける
 */
export function flagEmails(counts, domains = []) {
  const ok = (email) => {
    const at = email.lastIndexOf('@');
    const local = email.slice(0, at).toLowerCase();
    const domain = at < 0 ? '' : email.slice(at + 1).toLowerCase();
    return domain === 'users.noreply.github.com' || domain === 'github.com' || local === 'noreply' || domains.map((d) => d.toLowerCase()).includes(domain);
  };
  return Object.entries(counts)
    .map(([email, n]) => ({ email, n, flagged: !ok(email) }))
    .sort((a, b) => b.n - a.n);
}

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'], ...opts }).trim();
}

/** 失敗しても止めず { ok, out, err } を返す */
function tryRun(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: ROOT, ...opts });
  return { ok: r.status === 0, status: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}

function gh(args, opts = {}) {
  return sh('gh', args, opts);
}

/** gh api。body があれば JSON で渡す。失敗は { ok:false, status, err } */
function api(method, route, body) {
  const args = ['api', '-X', method, route, '-H', 'Accept: application/vnd.github+json'];
  const opts = {};
  if (body !== undefined) {
    args.push('--input', '-');
    opts.input = JSON.stringify(body);
  }
  const r = tryRun('gh', args, opts);
  let json = null;
  try {
    json = r.out ? JSON.parse(r.out) : null;
  } catch {
    json = null;
  }
  // 失敗のとき gh は本文（{"status":"422",…}）を stdout に、「gh: … (HTTP 403)」を stderr に出す
  const m = /\(HTTP (\d+)\)/.exec(r.err);
  const http = r.ok ? 200 : m ? Number(m[1]) : json?.status ? Number(json.status) : null;
  return { ...r, json, http };
}

function repoInfo() {
  return JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner,visibility,hasDiscussionsEnabled,defaultBranchRef,url']));
}

function me() {
  return gh(['api', 'user', '--jq', '.login']);
}

function assertAdmin(nameWithOwner) {
  const login = me();
  const perm = api('GET', `repos/${nameWithOwner}/collaborators/${login}/permission`).json?.permission;
  if (perm !== 'admin') throw new Error(`gh のアカウント ${login} は ${nameWithOwner} の admin ではありません（${perm ?? '不明'}）。gh auth switch で本人のアカウントにしてください`);
  return login;
}

// ---- status -----------------------------------------------------------------

function status() {
  const repo = repoInfo();
  const name = repo.nameWithOwner;
  console.log(`リポジトリ: ${name}`);
  console.log(`  公開: ${repo.visibility}`);
  console.log(`  Discussions: ${repo.hasDiscussionsEnabled ? 'on' : 'off'}`);

  const rs = api('GET', `repos/${name}/rulesets`);
  if (!rs.ok) console.log(`  Ruleset: 読めない（HTTP ${rs.http}: private の Free プランでは使えない。public にしてから）`);
  else {
    for (const name of [RULESET_NAME, TAG_RULESET_NAME]) {
      const mine = (rs.json ?? []).find((r) => r.name === name);
      console.log(`  Ruleset "${name}": ${mine ? `あり（id ${mine.id}, ${mine.enforcement}）` : '無し'}`);
    }
    const rules = api('GET', `repos/${name}/rules/branches/${repo.defaultBranchRef?.name ?? 'main'}`);
    if (rules.ok) {
      const kinds = (rules.json ?? []).map((r) => r.type);
      console.log(`  main に効いている rules: ${kinds.length ? kinds.join(', ') : '無し'}`);
      const checks = (rules.json ?? []).find((r) => r.type === 'required_status_checks')?.parameters?.required_status_checks?.map((c) => c.context);
      if (checks) console.log(`  必須チェック: ${checks.join(', ')}`);
    }
  }

  const wf = api('GET', `repos/${name}/actions/permissions/workflow`);
  console.log(`  Actions が PR を承認できる: ${wf.ok ? (wf.json?.can_approve_pull_request_reviews ? 'on（off にする）' : 'off') : '読めない'}`);
  const fork = api('GET', `repos/${name}/actions/permissions/fork-pr-contributor-approval`);
  console.log(`  fork の PR の Actions の承認: ${fork.ok ? fork.json?.approval_policy : `読めない（HTTP ${fork.http}: private では設定できない）`}`);

  const pvr = api('GET', `repos/${name}/private-vulnerability-reporting`);
  console.log(`  脆弱性の非公開報告: ${pvr.ok ? (pvr.json?.enabled ? 'on' : 'off') : `読めない（HTTP ${pvr.http}: public だけ）`}`);

  const r = api('GET', `repos/${name}`).json ?? {};
  const sa = r.security_and_analysis ?? {};
  console.log(`  secret scanning: ${sa.secret_scanning?.status ?? '無し'} / push protection: ${sa.secret_scanning_push_protection?.status ?? '無し'}`);
  console.log(`  Web 編集の sign-off 必須: ${r.web_commit_signoff_required ? 'on' : 'off'}`);
  const va = api('GET', `repos/${name}/vulnerability-alerts`);
  const asf = api('GET', `repos/${name}/automated-security-fixes`);
  console.log(`  Dependabot alerts: ${va.ok ? 'on' : 'off'} / security updates: ${asf.ok && asf.json?.enabled ? 'on' : 'off'}`);
  const co = api('GET', `repos/${name}/codeowners/errors`);
  console.log(`  CODEOWNERS の誤り: ${co.ok ? (co.json?.errors?.length ?? 0) : '読めない'} 件`);
}

// ---- check ------------------------------------------------------------------

function git(args) {
  const r = tryRun('git', ['-c', 'core.quotepath=false', ...args]);
  // grep の 1 は「一致なし」。取得・走査の失敗を「無し」にしない
  if (!r.ok && !(args[0] === 'grep' && r.status === 1)) throw new Error('git の検査に失敗したため公開を止めました');
  return r.out.split('\n').filter(Boolean);
}

function check(opts) {
  const repo = repoInfo();
  const name = repo.nameWithOwner;
  const problems = [];
  const note = (s) => console.log(`  ${s}`);

  console.log('1. アカウント');
  try {
    note(`admin: ${assertAdmin(name)}`);
  } catch (e) {
    problems.push(e.message);
    note(e.message);
  }

  console.log('2. 開いている PR（公開前に入れるか閉じる）');
  const open = JSON.parse(gh(['pr', 'list', '--state', 'open', '--json', 'number', '--limit', '100']));
  note(open.length ? open.map((p) => `#${p.number}`).join(', ') : '無し');

  console.log('3. 全ブランチ・タグ・PR の完全な履歴を取得する');
  const shallow = git(['rev-parse', '--is-shallow-repository'])[0] === 'true';
  const pulled = tryRun('git', ['fetch', '-q', '--prune', ...(shallow ? ['--unshallow'] : []), 'origin',
    '+refs/heads/*:refs/publish/branches/*', '+refs/tags/*:refs/publish/tags/*', '+refs/pull/*/head:refs/publish/pull/*']);
  if (!pulled.ok || git(['rev-parse', '--is-shallow-repository'])[0] === 'true') throw new Error('完全な履歴を取得できないため公開を止めました');
  note(`${git(['for-each-ref', 'refs/publish/']).length} 本`);

  console.log('4. 出してはいけない語（--words / PUBLISH_DENY_WORDS。中身は書かない）');
  const words = wordsFrom(opts);
  if (!words.length) note('語の一覧が無いので飛ばした。顧客の名前などがあるなら --words-file か --words で渡す');
  // 最後のページまで取得する。検索索引や件数上限に頼らず、コメントも文字列で照合する。
  const pages = (route) => {
    const r = tryRun('gh', ['api', '--paginate', `repos/${name}/${route}`, '--jq', '.[]']);
    if (!r.ok) throw new Error('公開対象の本文を取得できないため公開を止めました');
    return r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };
  const issues = words.length ? pages('issues?state=all&per_page=100') : [];
  const comments = words.length ? [...pages('issues/comments?per_page=100'), ...pages('pulls/comments?per_page=100')] : [];
  // 承認・変更要求に添えた総評は、行コメントとは別の API。閉じた PR も対象。
  for (const pr of issues.filter((i) => i.pull_request)) comments.push(...pages(`pulls/${pr.number}/reviews?per_page=100`));
  const releases = pages('releases?per_page=100');
  for (const w of words) {
    const hits = [];
    // 出力は番号と件数だけ。別の禁止語を含む題名・ファイル名・タグも表示しない。
    const tree = git(['grep', '-i', '-F', '-l', '--', w]);
    if (tree.length) hits.push(`今の木 ${tree.length} ファイル`);
    const msgs = git(['log', '--all', '-i', '-F', `--grep=${w}`, '--format=%h']);
    if (msgs.length) hits.push(`コミットの文面 ${msgs.length} 件`);
    // 親ごとに見るので同じマージが親の数だけ出る。数えるのは重ねずに
    const content = [...new Set(git(pastContentArgs(w)))];
    if (content.length) hits.push(`過去の中身 ${content.length} コミット（閉じた PR も含む）`);
    const refs = git(['for-each-ref', '--format=%(refname)', 'refs/publish/']).filter((r) => containsWord(r, w));
    if (refs.length) hits.push(`ブランチ・タグ名 ${refs.length} 件`);
    const found = issues.filter((i) => containsWord(i.title, w) || containsWord(i.body, w));
    if (found.length) hits.push(`Issue・PR の題と本文 ${found.length} 件: ${found.map((i) => `#${i.number}`).join(', ')}`);
    const foundComments = comments.filter((c) => containsWord(c.body, w));
    if (foundComments.length) hits.push(`Issue・PR のコメント ${foundComments.length} 件`);
    const rels = releases.filter((r) => containsWord(r.name, w) || containsWord(r.body, w) || containsWord(r.tag_name, w));
    if (rels.length) hits.push(`Release ${rels.length} 件`);
    const label = `語 ${words.indexOf(w) + 1}`;
    if (hits.length) {
      problems.push(`${label} が残っている`);
      note(`${label}: 見つかった`);
      for (const h of hits) note(`  - ${h}`);
    } else note(`${label}: 無し`);
  }

  console.log('5. 秘密（gitleaks、全履歴。閉じた PR も含む）');
  if (tryRun('gitleaks', ['version']).ok) {
    const r = tryRun('gitleaks', ['git', '--log-opts=--all', '--config', '.gitleaks.toml', '--no-banner', '--redact', '--exit-code', '1', '.']);
    if (r.ok) note('無し');
    else {
      problems.push('gitleaks が検出または検査に失敗した（手元で結果を確認する）');
      note('秘密の検査が通らなかったため公開を止める');
    }
  } else {
    problems.push('gitleaks を実行できない（brew install gitleaks）');
    note('gitleaks を実行できないため公開を止める');
  }

  console.log('6. メール（作者・コミットした人・Co-authored-by と Signed-off-by。公開すると全部のコミットで見える。印は noreply でも --domains でもないもの）');
  const counts = {};
  for (const line of git(['log', '--all', '--format=%ae%n%ce%n%(trailers:key=Co-authored-by,key=Signed-off-by,valueonly)'])) {
    const m = /<([^>]+)>\s*$/.exec(line);
    const e = (m ? m[1] : line).trim();
    if (e.includes('@')) counts[e] = (counts[e] ?? 0) + 1;
  }
  const flagged = flagEmails(counts, parseList(opts.domains ?? process.env.PUBLISH_OK_DOMAINS));
  for (const f of flagged) note(`${f.flagged ? '! ' : '  '}${String(f.n).padStart(5)}  ${maskWords(f.email, words)}`);
  if (flagged.some((f) => f.flagged)) {
    problems.push('公開を確認していないメールがある（確認済みのドメインだけ --domains に渡す）');
    note('印の付いたものを残すか、履歴を作り直すかは本人が決める（docs/oss-publish.md）');
  }

  console.log('7. 見える範囲（git の外は #561: Actions のログと画像・Release の添付・Wiki も public で見える）');
  const runs = tryRun('gh', ['api', `repos/${name}/actions/runs?per_page=1`, '--jq', '.total_count']);
  note(`リモートのブランチ ${git(['for-each-ref', 'refs/publish/branches/']).length} 本・タグ ${git(['for-each-ref', 'refs/publish/tags/']).length} 本・Release ${releases.length} 件・Actions の run ${runs.ok ? runs.out : '?'} 回・Issue と PR は全部（閉じたものも）`);
  note('古い run のログを消すなら: gh run list --limit 1000 --json databaseId --jq ".[].databaseId" | xargs -n1 gh run delete');

  console.log('');
  if (problems.length) {
    console.log(`公開前に片付けるもの ${problems.length} 件:\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
  } else console.log('検査では見つからなかった。開いている PR と作者のメールは目で見て決める');
}

// ---- fresh（履歴を引き継がない新しいリポジトリ） -----------------------------

export const FRESH_AUTHOR = 'gnosis-echo <noreply@gnosis-echo.com>';
export const FRESH_MESSAGE = 'gnosis-echo を公開する\n\nこれより前の履歴は非公開のリポジトリに残している。';

/** 「名前 <メール>」を git の環境変数に。作者とコミットした人を同じにする */
export function authorEnv(author) {
  const m = /^\s*(.+?)\s*<([^>]+)>\s*$/.exec(author ?? '');
  if (!m) throw new Error(`--author は「名前 <メール>」の形で: ${author}`);
  return { GIT_AUTHOR_NAME: m[1], GIT_AUTHOR_EMAIL: m[2], GIT_COMMITTER_NAME: m[1], GIT_COMMITTER_EMAIL: m[2] };
}

/** 古い方の Release の中で一番大きい版（rc も同じ v1.2.3 の形）。新しい方の版出しはこれより上から数える */
export function versionFloor(tagNames) {
  const vs = tagNames.map((t) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(t)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  vs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return vs.length ? vs.at(-1).join('.') : null;
}

/** 変数・Environment・ラベルのうち、値を読み戻せて写せるもの。秘密と Webhook は読み戻せないので人が入れ直す */
export const FRESH_ENVIRONMENT = 'release';

function fresh(opts) {
  const to = opts.to || 'gnosis-inc/gnosis-echo';
  const history = opts.history || 'gnosis-inc/gnosis-echo-history';
  if (to === history) throw new Error('--to と --history が同じです。古い方を改名してから、空の新しいリポジトリを --to に渡してください');
  const words = wordsFrom(opts);
  const env = { ...process.env, ...authorEnv(opts.author || FRESH_AUTHOR) };
  const problems = [];
  const note = (s) => console.log(`  ${s}`);

  console.log(`1. 古い方（${history}）の main を取る`);
  const url = (name) => `https://github.com/${name}.git`;
  if (!tryRun('git', ['fetch', '-q', url(history), '+refs/heads/main:refs/publish/fresh-source']).ok) throw new Error(`${history} の main を取得できません`);
  const source = git(['rev-parse', 'refs/publish/fresh-source'])[0];
  note(`main ${source.slice(0, 7)}`);

  console.log('2. 親の無いコミットを 1 つ作る（中身は main の木そのまま）');
  const tree = git(['rev-parse', `${source}^{tree}`])[0];
  const made = tryRun('git', ['commit-tree', tree, '-m', FRESH_MESSAGE], { env });
  if (!made.ok) throw new Error(`コミットを作れません: ${made.err}`);
  const commit = made.out;
  git(['update-ref', 'refs/publish/fresh', commit]);
  note(`${commit.slice(0, 7)}（refs/publish/fresh、作者 ${env.GIT_AUTHOR_NAME} <${env.GIT_AUTHOR_EMAIL}>）`);

  console.log('3. このコミットを検査する（出してはいけない語・秘密・メール）');
  if (!words.length) problems.push('語の一覧が無い（--words-file で渡す）');
  for (const w of words) {
    const hit = git(['grep', '-i', '-F', '-l', '-e', w, commit]);
    if (hit.length) problems.push(`語 ${words.indexOf(w) + 1} が ${hit.length} ファイルにある`);
  }
  note(words.length ? `語 ${words.length} 個を調べた` : '語の一覧が無い');
  // 送るコミットそのものを見る（親が無いので、そのコミットの差分 = 木の全部。archive は export-ignore などで中身が変わりうる）
  const leaks = tryRun('gitleaks', ['git', `--log-opts=-1 ${commit}`, '--config', path.join(ROOT, '.gitleaks.toml'), '--no-banner', '--redact', '--exit-code', '1', ROOT]);
  if (!leaks.ok) problems.push(leaks.status === 1 ? 'gitleaks が秘密を見つけた（手元で確かめる）' : 'gitleaks を実行できない（brew install gitleaks）');
  note(leaks.ok ? '秘密: 無し' : '秘密: 検査が通らない');
  const emails = git(['log', '-1', '--format=%ae%n%ce', commit]);
  const flagged = flagEmails(Object.fromEntries(emails.map((e) => [e, 1])), parseList(opts.domains ?? process.env.PUBLISH_OK_DOMAINS)).filter((f) => f.flagged);
  if (flagged.length) problems.push(`作者のメールが noreply でも --domains でもない: ${flagged.map((f) => f.email).join(', ')}`);
  note(`メール: ${[...new Set(emails)].join(', ')}`);

  const releases = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${history}/releases?per_page=100`])).flat();
  const floor = versionFloor(releases.filter((r) => !r.draft).map((r) => r.tag_name));
  note(`版の下限 ECHO_VERSION_FLOOR: ${floor ?? '無し'}`);

  if (problems.length) {
    console.log(`\n片付けるもの ${problems.length} 件:\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
    return;
  }
  if (!opts.yes) {
    console.log(`\n検査は通った。--yes を付けると ${to}（非公開で空のもの）へ push し、変数・Environment・ラベルを写す`);
    return;
  }

  console.log(`4. 行き先 ${to} を確かめる（非公開で空のときだけ書く）`);
  assertAdmin(to);
  const target = api('GET', `repos/${to}`);
  if (!target.ok) throw new Error(`${to} が無い（gh repo create ${to} --private）`);
  if (target.json?.visibility !== 'private') throw new Error(`${to} は ${target.json?.visibility}。非公開のリポジトリにだけ書きます`);
  const remote = tryRun('git', ['ls-remote', url(to)]);
  if (!remote.ok) throw new Error(`${to} の中身を確かめられないので止めました: ${remote.err}`);
  if (remote.out) throw new Error(`${to} は空ではありません。履歴が混ざらないよう、空のリポジトリにだけ書きます`);
  const old = api('GET', `repos/${history}`).json;
  if (old?.visibility !== 'private') throw new Error(`古い方 ${history} が非公開ではありません（${old?.visibility ?? '無い'}）`);

  console.log('5. push');
  const pushed = tryRun('git', ['push', url(to), `${commit}:refs/heads/main`]);
  if (!pushed.ok) throw new Error(`push できません: ${pushed.err}`);
  note(`main ← ${commit.slice(0, 7)}`);

  console.log('6. 変数・Environment・ラベルを写す');
  // 読めなかったものを「無し」にしない（保護や入れ直す秘密を見落とす）。Environment だけは 404 = 無い
  const read = (route, { missingOk = false } = {}) => {
    const r = api('GET', route);
    if (r.ok) return r.json;
    if (missingOk && r.http === 404) return null;
    throw new Error(`${route} を読めないので止めました（HTTP ${r.http}）。push は済んでいるので、直してから残りを手で写す`);
  };
  const must = (label, r) => {
    if (!r.ok) {
      problems.push(`${label}（HTTP ${r.http}）`);
      note(`${label}: できない`);
    }
  };
  const vars = read(`repos/${history}/actions/variables?per_page=100`).variables ?? [];
  const extra = [{ name: 'ECHO_HISTORY_REPO', value: history }, ...(floor ? [{ name: 'ECHO_VERSION_FLOOR', value: floor }] : [])];
  for (const v of [...vars.filter((v) => !extra.some((e) => e.name === v.name)), ...extra]) must(`変数 ${v.name}`, api('POST', `repos/${to}/actions/variables`, { name: v.name, value: v.value }));
  note(`変数 ${vars.length + extra.length} 個`);
  const envSrc = read(`repos/${history}/environments/${FRESH_ENVIRONMENT}`, { missingOk: true });
  if (envSrc) {
    const policy = envSrc.deployment_branch_policy ?? null;
    must(`Environment ${FRESH_ENVIRONMENT}`, api('PUT', `repos/${to}/environments/${FRESH_ENVIRONMENT}`, { deployment_branch_policy: policy }));
    if (policy?.custom_branch_policies) {
      const branches = read(`repos/${history}/environments/${FRESH_ENVIRONMENT}/deployment-branch-policies`).branch_policies ?? [];
      for (const b of branches) must(`使えるブランチ ${b.name}`, api('POST', `repos/${to}/environments/${FRESH_ENVIRONMENT}/deployment-branch-policies`, { name: b.name, type: b.type ?? 'branch' }));
    }
    const evars = read(`repos/${history}/environments/${FRESH_ENVIRONMENT}/variables?per_page=100`).variables ?? [];
    for (const v of evars) must(`${FRESH_ENVIRONMENT} の変数 ${v.name}`, api('POST', `repos/${to}/environments/${FRESH_ENVIRONMENT}/variables`, { name: v.name, value: v.value }));
    note(`Environment ${FRESH_ENVIRONMENT}（変数 ${evars.length} 個）`);
  }
  const have = new Set((read(`repos/${to}/labels?per_page=100`) ?? []).map((l) => l.name));
  const labels = JSON.parse(gh(['api', '--paginate', '--slurp', `repos/${history}/labels?per_page=100`])).flat();
  for (const l of labels.filter((l) => !have.has(l.name))) must(`ラベル ${l.name}`, api('POST', `repos/${to}/labels`, { name: l.name, color: l.color, description: l.description ?? '' }));
  note(`ラベル ${labels.length} 個`);

  const secrets = (read(`repos/${history}/actions/secrets?per_page=100`).secrets ?? []).map((s) => s.name);
  const envSecrets = (envSrc ? read(`repos/${history}/environments/${FRESH_ENVIRONMENT}/secrets?per_page=100`).secrets ?? [] : []).map((s) => s.name);
  const hooks = (read(`repos/${history}/hooks`) ?? []).map((h) => new URL(h.config?.url ?? 'https://?').host);
  console.log('\n人が入れ直すもの（GitHub から値を読み戻せない）:');
  note(`リポジトリの秘密: ${secrets.join(', ') || '無し'}`);
  note(`${FRESH_ENVIRONMENT} の秘密: ${envSecrets.join(', ') || '無し'}`);
  note(`Webhook: ${hooks.join(', ') || '無し'}`);
  note('セルフホストのランナー（repo に登録したもの）・Discussions・Dependabot の設定');
  if (problems.length) {
    console.log(`\n写せなかったもの ${problems.length} 件:\n  - ${problems.join('\n  - ')}`);
    process.exitCode = 1;
  }
}

// ---- switches ---------------------------------------------------------------

function discussions() {
  const repo = repoInfo();
  if (repo.hasDiscussionsEnabled) return console.log('Discussions は開いている');
  gh(['repo', 'edit', repo.nameWithOwner, '--enable-discussions']);
  console.log(`Discussions を開いた: ${repo.url}/discussions`);
}

function makePublic(opts) {
  const repo = repoInfo();
  if (repo.visibility.toLowerCase() === 'public') return console.log('もう public');
  if (!opts.yes) {
    console.error(`${repo.nameWithOwner} を public にします。戻せません（履歴・ブランチ・Issue・PR が全部見える）。先に \`check\` を通し、よければ --yes を付けてください`);
    process.exitCode = 1;
    return;
  }
  // 履歴を引き継がずに作り直したリポジトリ（fresh）では、#561 は古い方（ECHO_HISTORY_REPO）にある
  const historyRepo = api('GET', `repos/${repo.nameWithOwner}/actions/variables/ECHO_HISTORY_REPO`).json?.value || repo.nameWithOwner;
  const audit = JSON.parse(gh(['issue', 'view', '561', '--repo', historyRepo, '--json', 'state']));
  if (audit.state !== 'CLOSED') throw new Error('#561 の公開前確認が終わっていないため公開を止めました');
  const actions = api('GET', `repos/${repo.nameWithOwner}/actions/permissions`);
  if (!actions.ok || actions.json?.enabled !== false) throw new Error('署名用の秘密を守るため、Actions を停止してから公開してください（docs/oss-publish.md）');
  assertAdmin(repo.nameWithOwner);
  gh(['repo', 'edit', repo.nameWithOwner, '--visibility', 'public', '--accept-visibility-change-consequences']);
  console.log(`public にした: ${repo.url}`);
}

function ruleset(opts) {
  const repo = repoInfo();
  const name = repo.nameWithOwner;
  const payloads = [rulesetPayload(), tagRulesetPayload()];
  if (opts['dry-run']) {
    console.log(JSON.stringify(payloads, null, 2));
    return;
  }
  const list = api('GET', `repos/${name}/rulesets`);
  if (!list.ok) throw new Error(`Ruleset を読めない（HTTP ${list.http}）。Free プランでは public にしてから:\n${list.err}`);
  for (const payload of payloads) {
    const mine = (list.json ?? []).find((r) => r.name === payload.name);
    const r = mine ? api('PUT', `repos/${name}/rulesets/${mine.id}`, payload) : api('POST', `repos/${name}/rulesets`, payload);
    if (!r.ok) throw new Error(`Ruleset "${payload.name}" を${mine ? '更新' : '作成'}できない（HTTP ${r.http}）:\n${r.err}`);
    console.log(`Ruleset "${payload.name}" を${mine ? '更新' : '作成'}した（id ${r.json?.id}）: ${repo.url}/rules/${r.json?.id}`);
  }
}

function settings() {
  const repo = repoInfo();
  const name = repo.nameWithOwner;
  const step = (label, r) => {
    if (r.ok) console.log(`  ${label}: on`);
    else {
      console.log(`  ${label}: できない（HTTP ${r.http}）${/private/i.test(r.err) ? ' private では設定できない' : ''}`);
      process.exitCode = 1;
    }
  };
  console.log('設定');
  step('初回の貢献者の Actions を承認制', api('PUT', `repos/${name}/actions/permissions/fork-pr-contributor-approval`, { approval_policy: 'first_time_contributors' }));
  step('Actions は PR を承認できない（ワークフローが承認 1 を満たせないように）', api('PUT', `repos/${name}/actions/permissions/workflow`, { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false }));
  step('脆弱性の非公開報告（SECURITY.md の窓口）', api('PUT', `repos/${name}/private-vulnerability-reporting`));
  step(
    'secret scanning と push protection',
    api('PATCH', `repos/${name}`, {
      security_and_analysis: { secret_scanning: { status: 'enabled' }, secret_scanning_push_protection: { status: 'enabled' } },
    }),
  );
  step('Web 編集の sign-off 必須（DCO）', api('PATCH', `repos/${name}`, { web_commit_signoff_required: true }));
  step('Dependabot alerts', api('PUT', `repos/${name}/vulnerability-alerts`));
  step('Dependabot security updates', api('PUT', `repos/${name}/automated-security-fixes`));
}

function verify() {
  const repo = repoInfo();
  const name = repo.nameWithOwner;
  const branch = repo.defaultBranchRef?.name ?? 'main';
  console.log('ci.yml を手で 1 回回す（public なら無料枠で動く）');
  const before = JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId']))[0]?.databaseId;
  gh(['workflow', 'run', 'ci.yml', '--ref', branch]);
  let id = null;
  for (let i = 0; i < 20 && !id; i++) {
    const latest = JSON.parse(gh(['run', 'list', '--workflow', 'ci.yml', '--event', 'workflow_dispatch', '--limit', '1', '--json', 'databaseId']))[0]?.databaseId;
    if (latest && latest !== before) id = latest;
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  }
  if (!id) throw new Error('回した run が見つからない（gh run list --workflow ci.yml で確かめる）');
  console.log(`  run ${id}: ${repo.url}/actions/runs/${id}`);
  const watch = spawnSync('gh', ['run', 'watch', String(id), '--exit-status'], { cwd: ROOT, stdio: 'inherit' });
  if (watch.status !== 0) {
    console.error('  CI が通らなかった。Ruleset を入れたままだと main に入れられないので、先に直す');
    process.exitCode = 1;
  }
  const rules = api('GET', `repos/${name}/rules/branches/${branch}`);
  if (rules.ok) {
    const kinds = (rules.json ?? []).map((r) => r.type);
    console.log(`${branch} に効いている rules: ${kinds.length ? kinds.join(', ') : '無し'}`);
  }
  console.log(`次: 小さな PR を 1 つ作り、本人の \`npm run review -- <PR> --merge\` で入ること（bypass）を確かめる。外の人の PR は result・signoff・承認 1 が揃うまでマージできない`);
}

// ---- main -------------------------------------------------------------------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
  const run = {
    status,
    check: () => check(opts),
    discussions,
    public: () => { check(opts); if (!process.exitCode) makePublic(opts); },
    ruleset: () => ruleset(opts),
    settings,
    verify,
    fresh: () => fresh(opts),
    all: () => {
      check(opts);
      if (process.exitCode) return console.error('check で見つかったので public にしない');
      discussions();
      makePublic(opts);
      if (process.exitCode) return;
      ruleset(opts);
      settings();
      console.log('次: docs/oss-publish.md に従い release Environment へ秘密を移し、保護を確認して Actions を再開してから verify を実行してください');
    },
  }[cmd];
  if (!run) {
    console.error('使い方: node scripts/publish.mjs status | check [--words-file f] [--words a,b] [--domains x.y] | fresh [--to o/n] [--history o/n] [--author "名前 <メール>"] --words-file f [--yes] | discussions | public --yes | ruleset [--dry-run] | settings | verify | all --yes [--words-file f]');
    process.exit(2);
  }
  try {
    run();
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
