import fs from 'node:fs';
import path from 'node:path';
import { listChanges } from './changes.ts';
import { reviewFile, reviewsDir, readReview } from './store.ts';
import type { ReviewEvidence, ReviewRun, ReviewTarget } from './types.ts';

/**
 * スマホへ送る変更の判断待ち（#1440）: 最近の変更の AI の確認が見終わり、人がまだ「見た」も判断も付けていない画面。
 * 写真の無い画面は、スマホでは判断できないので出さない
 */
export type PendingVerdict = {
  changeId: string; label: string; title: string; runId: string; targetId: string; name: string; expected: string;
  observed: 'expected' | 'different' | 'blocked'; actual: string;
  /** 人が見る AI の結果の時刻（これより後に別の結果が付いたら、判断を受けない） */
  resultAt: string;
  after: { image: string; at: string };
  before?: { image: string; at: string };
};
/**
 * 何度も読み直さないための覚え。shots = 変更前の写真（確認の id と画面ごとに 1 回だけ探す。無ければ null）、
 * runs = 最近の変更の確認（保存は写真入りで大きいので、ファイルが変わったときだけ読む）
 */
export type PastShots = { shots: Map<string, { image: string; at: string } | null>; runs: Map<string, { stamp: string; run: ReviewRun }> };
export const newPastShots = (): PastShots => ({ shots: new Map(), runs: new Map() });

const CHANGES = 3, SCREENS = 12, PAST_RUNS = 10, PAST_MAX_BYTES = 20_000_000;
const ORDER = { different: 0, blocked: 1, expected: 2 };

export function pendingVerdicts(root: string, past: PastShots, running: (runId: string) => boolean): PendingVerdict[] {
  const out: PendingVerdict[] = [];
  let older: ReviewRun[] | undefined;
  const all = listChanges(root).filter((c) => !c.superseded && !c.error && c.run);
  // まとめて確かめた変更は同じ確認を指す（#1701）。同じ画面を何度も聞かないよう、確認ごとに 1 件（一番新しい変更）だけ見る
  const recent = all.filter((c, i) => all.findIndex((x) => x.run === c.run) === i).slice(0, CHANGES);
  for (const id of past.runs.keys()) if (!recent.some((c) => c.run === id)) past.runs.delete(id);
  for (const change of recent) {
    let run: ReviewRun;
    try {
      const { mtimeMs, size } = fs.statSync(reviewFile(root, change.run!)), stamp = `${root}:${mtimeMs}:${size}`, known = past.runs.get(change.run!);
      run = known?.stamp === stamp ? known.run : readReview(root, change.run!);
      past.runs.set(change.run!, { stamp, run });
    } catch { continue; }
    if (run.ended || run.superseded || running(run.id)) continue;
    for (const target of run.targets) {
      const last = target.results.at(-1);
      if (last?.method !== 'ai' || last.state === 'excluded' || all.some((c) => c.run === change.run && c.seen?.includes(target.id))) continue;
      const observed = last.observed ?? (last.state === 'judgement' ? 'blocked' : last.state);
      // その結果を付けたときの写真だけ（後で撮り足した写真を、当時の証拠として見せない）
      const after = target.evidence.filter((e) => e.side === 'after' && last.evidence.includes(e.id)).at(-1);
      if (!after) continue;
      const key = `${run.id}:${target.id}`;
      if (!past.shots.has(key)) past.shots.set(key, pastShot(run, target, () => (older ??= olderRuns(root))));
      const before = past.shots.get(key);
      out.push({
        changeId: change.id, label: change.label, title: change.title, runId: run.id, targetId: target.id, name: target.name, expected: target.expected,
        observed, actual: last.actual, resultAt: last.at, after: { image: after.image, at: after.at }, ...(before ? { before } : {}),
      });
    }
  }
  return out.sort((a, b) => ORDER[a.observed] - ORDER[b.observed]).slice(0, SCREENS);
}

/** 同じ画面を、前の版で確かめたときの写真（同じ環境・同じアカウントのものだけ）。確認に変更前の写真があればそれ */
function pastShot(run: ReviewRun, target: ReviewTarget, runs: () => ReviewRun[]): { image: string; at: string } | null {
  const own = target.evidence.filter((e) => e.side === 'before').at(-1);
  if (own) return { image: own.image, at: own.at };
  const same = (x: ReviewTarget) => target.screenId ? x.screenId === target.screenId : !x.screenId && x.path === target.path && x.name === target.name;
  let found: ReviewEvidence | undefined;
  for (const old of runs()) {
    if (old.at >= run.at || old.pr.head === run.pr.head || old.settings.after !== run.settings.after || old.automation?.account !== run.automation?.account || Boolean(old.environment) !== Boolean(run.environment)) continue;
    for (const e of old.targets.filter(same).flatMap((x) => x.evidence)) if (e.side === 'after' && (!found || e.at > found.at)) found = e;
  }
  return found ? { image: found.image, at: found.at } : null;
}

/** 最近の確認（保存は写真入りで大きいので、数と大きさを切る） */
function olderRuns(root: string): ReviewRun[] {
  const dir = reviewsDir(root);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
    .flatMap((n) => { try { const s = fs.lstatSync(path.join(dir, n)); return s.size <= PAST_MAX_BYTES ? [{ id: n.slice(0, -5), mtime: s.mtimeMs }] : []; } catch { return []; } })
    .sort((a, b) => b.mtime - a.mtime).slice(0, PAST_RUNS)
    .flatMap(({ id }) => { try { return [readReview(root, id)]; } catch { return []; } });
}
