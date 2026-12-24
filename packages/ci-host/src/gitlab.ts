/**
 * GitLab の runner（gitlab-runner）を、決めた本数に合わせて動かす。
 *
 * - 本数は config.toml の先頭の `concurrent` を書き換える。runner は自分で読み直すので起こし直さない
 * - 0 本は SIGQUIT で「走っているジョブを終えてから止まる」
 * - スリープ直前（handoff）は SIGTERM。runner は走っているジョブを `unknown_failure` で GitLab に返してから止まる
 *   （2〜15 秒）。やり直しは使い手の .gitlab-ci.yml の `retry` に任せる
 *   （when: [runner_system_failure, stuck_or_timeout_failure, unknown_failure]）。手放さずに眠ると、GitLab は
 *   runner の便りが 1 時間途絶えるまでジョブを走っているものとして待つ
 *
 * runner は launchd のエージェントとして動いている前提（`gnosis-echo ci install` が入れる。launchd.ts）。
 */
import fs from 'node:fs';
import { run as defaultRun, type Run } from './mac';

export interface GitLabRunner {
  /** gitlab-runner の config.toml */
  config: string;
  /** runner を動かす launchd のラベル */
  label: string;
  /** ジョブのコンテナが走る docker の socket（走っているジョブがあるかを見る） */
  dockerSocket: string;
}

/** config.toml の先頭の `concurrent = N` を書き換える。無ければ先頭に足す */
export function setConcurrent(text: string, n: number): string {
  if (/^concurrent\s*=/m.test(text)) return text.replace(/^concurrent\s*=\s*\d+/m, `concurrent = ${n}`);
  return `concurrent = ${n}\n${text}`;
}

function target(label: string): string {
  return `gui/${process.getuid?.() ?? 0}/${label}`;
}

export async function runnerRunning(r: GitLabRunner, exec: Run = defaultRun): Promise<boolean> {
  return (await exec('launchctl', ['print', target(r.label)])).includes('state = running');
}

/** runner のジョブのコンテナ（gitlab-runner が付けるラベル）が 1 つでも動いているか */
export async function jobsRunning(r: GitLabRunner, exec: Run = defaultRun): Promise<boolean> {
  const out = await exec('docker', ['-H', `unix://${r.dockerSocket}`, 'ps', '-q', '--filter', 'label=com.gitlab.gitlab-runner.job.id']);
  return out.trim().length > 0;
}

/** 反映でやったこと（CLI・画面がこれで文を選び、英語にもする） */
export type ApplyAction = { kind: 'concurrent'; jobs: number } | { kind: 'stop' } | { kind: 'start' };

/**
 * 本数を反映する。やったことを返す（変えることが無ければ空）。
 * mayStart は起こす直前に呼ぶ。false なら起こさない（launchctl が固まっている間に handoff が始まったときに、
 * 手放した runner を起こし直さないため。呼び手は状態をここで読み直す）
 */
export async function applyJobs(
  r: GitLabRunner,
  jobs: number,
  opts: { dryRun?: boolean; exec?: Run; mayStart?: () => boolean } = {},
): Promise<ApplyAction[]> {
  const exec = opts.exec ?? defaultRun;
  const done: ApplyAction[] = [];
  const text = fs.readFileSync(r.config, 'utf8');
  // concurrent は 1 以上。0 本は runner を止めて表す
  const next = setConcurrent(text, Math.max(jobs, 1));
  if (next !== text) {
    done.push({ kind: 'concurrent', jobs: Math.max(jobs, 1) });
    if (!opts.dryRun) fs.writeFileSync(r.config, next);
  }
  const running = await runnerRunning(r, exec);
  if (jobs === 0 && running) {
    done.push({ kind: 'stop' });
    if (!opts.dryRun) await exec('launchctl', ['kill', 'SIGQUIT', target(r.label)]);
  } else if (jobs > 0 && !running && (opts.mayStart?.() ?? true)) {
    done.push({ kind: 'start' });
    if (!opts.dryRun) await exec('launchctl', ['kickstart', target(r.label)]);
  }
  return done;
}

/**
 * スリープ直前に、走っているジョブを GitLab に返して runner を止める。
 * macOS がスリープを待つのは 30 秒ほどなので、20 秒で止まらなければ SIGKILL する。
 */
/** not-running: 止まっていた / returned: ジョブを返して止めた / killed: 止まらず SIGKILL（返せなかったジョブは GitLab が 1 時間後に落とす） */
export type HandOffResult = 'not-running' | 'returned' | 'killed';

export async function handOff(r: GitLabRunner, opts: { exec?: Run; waitMs?: number; stepMs?: number } = {}): Promise<HandOffResult> {
  const exec = opts.exec ?? defaultRun;
  if (!(await runnerRunning(r, exec))) return 'not-running';
  await exec('launchctl', ['kill', 'SIGTERM', target(r.label)]);
  const step = opts.stepMs ?? 1000;
  for (let waited = 0; waited < (opts.waitMs ?? 20_000); waited += step) {
    await new Promise((resolve) => setTimeout(resolve, step));
    if (!(await runnerRunning(r, exec))) return 'returned';
  }
  await exec('launchctl', ['kill', 'SIGKILL', target(r.label)]);
  return 'killed';
}
