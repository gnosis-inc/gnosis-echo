/**
 * `gnosis-echo watch run|judge` の入口（引数の読み取りとファイルの読み書き）。中身は watch.ts・watch-run.ts。
 *
 *   watch run   --plan <yaml> --out <dir> [--base <URL>]
 *   watch judge --plan <yaml> --watch <dir> [--e2e <run --json の出力>] [--e2e-reason <文>] [--meta <名前>=<値> ...] [--out <dir>] [--json]
 */
import fs from 'node:fs';
import { blockedCategoryLabel, blockedSite } from '@gnosis-echo/core';
import path from 'node:path';
import { flagList, flagString } from './args';
import { t } from './i18n';
import { buildRecord, parseWatchPlan, renderRecord, summarizeE2e, verdictExitCode, type Sample, type WatchPlan, type WatchResult } from './watch';
import { runWatch } from './watch-run';

type Io = { out: (s: string) => void; json: (v: unknown) => void; fail: (message: string, code?: number) => never };

function readPlan(file: string | undefined, io: Io): WatchPlan {
  if (!file) io.fail(t('--plan <yaml> で計画を渡してください'));
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    io.fail(t('計画を読めません: {file}', { file }));
  }
  try {
    return parseWatchPlan(raw, path.basename(file).replace(/\.ya?ml$/i, ''));
  } catch (e) {
    io.fail(e instanceof Error ? e.message : String(e));
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readSamples(file: string): Sample[] | null {
  if (!fs.existsSync(file)) return null;
  const out: Sample[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Sample);
    } catch {
      // 止められた最後の 1 行が欠けていることがある。読めた分で数える
    }
  }
  return out;
}

export async function cmdWatch(positional: string[], flags: Record<string, string | true>, argv: string[], io: Io): Promise<void> {
  const sub = positional[0];
  if (sub === 'run') {
    const plan = readPlan(flagString(flags, 'plan'), io);
    const outDir = flagString(flags, 'out');
    if (!outDir) io.fail(t('--out <dir> で結果の置き場を渡してください'));
    const baseUrl = flagString(flags, 'base') ?? process.env.GNOSIS_ECHO_BASE_URL ?? plan.baseUrl;
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) io.fail(t('送り先がありません（--base・GNOSIS_ECHO_BASE_URL・計画の baseUrl のどれかに http(s) の URL）'));
    // 開かせないサイト（銀行・行政など）には、ブラウザと同じく要求を送らない
    const blocked = blockedSite(baseUrl);
    if (blocked) io.fail(t('{name}（{category}）には echo から要求を送れません: {url}', { name: blocked.name, category: blockedCategoryLabel(blocked.category), url: baseUrl }));
    const ac = new AbortController();
    // 止められたら（CI の取り消し・Ctrl-C）、そこまでの結果を書いて終わる
    const stop = () => ac.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const started = new Date().toISOString();
    io.out(t('見張りを始めます: {base}（{rate} 件/秒、要求 {n} 種）', { base: baseUrl, rate: plan.rate, n: plan.requests.length }));
    let result: WatchResult;
    try {
      result = await runWatch({ plan, baseUrl, outDir, cwd: process.cwd(), signal: ac.signal, log: (line) => io.out(`  ${line}`) });
    } catch (e) {
      io.fail(e instanceof Error ? e.message : String(e));
    }
    io.out(t('見張りを終えました（{start} から、理由 {reason}、送った {sent} 件）。結果: {dir}', { start: started, reason: result.stopReason, sent: result.sent, dir: outDir }));
    return;
  }
  if (sub === 'judge') {
    const plan = readPlan(flagString(flags, 'plan'), io);
    const watchDir = flagString(flags, 'watch');
    const watch = watchDir ? (readJson(path.join(watchDir, 'watch.json')) as WatchResult | null) : null;
    const samples = watchDir ? readSamples(path.join(watchDir, 'samples.jsonl')) : null;
    const e2eFile = flagString(flags, 'e2e');
    const e2eReason = flagString(flags, 'e2e-reason');
    const e2e = plan.criteria.e2e || e2eFile ? summarizeE2e(e2eFile ? readJson(e2eFile) : null, e2eReason) : null;
    const meta: Record<string, string> = {};
    for (const m of flagList(argv, 'meta')) {
      const eq = m.indexOf('=');
      if (eq <= 0) io.fail(t('--meta は <名前>=<値> で渡してください: {meta}', { meta: m }));
      meta[m.slice(0, eq)] = m.slice(eq + 1);
    }
    const record = buildRecord({ plan, watch, samples, e2e, meta });
    const outDir = flagString(flags, 'out') ?? watchDir;
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'record.json'), JSON.stringify(record, null, 2) + '\n');
      fs.writeFileSync(path.join(outDir, 'record.md'), renderRecord(record));
    }
    if (flags.json) io.json(record);
    else io.out(renderRecord(record));
    process.exitCode = verdictExitCode(record.verdict);
    return;
  }
  io.fail(t('watch の後ろに書けるのは run・judge です: {sub}', { sub: sub ?? '' }));
}
