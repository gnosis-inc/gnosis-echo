import fs from 'node:fs';
import crypto from 'node:crypto';
import { chromium, firefox, webkit, type Browser } from 'playwright';
import {
  bindStep,
  casePaths,
  chainValues,
  importCases,
  type ImportObservation,
  type Project,
  type RunnerCommand,
  type RunnerEvent,
  type OpenConfig,
  contextScreen,
} from '@gnosis-echo/core';
import { execWebStep, isLoginWall } from './drivers/web';
import { capture, liveFrames, settle } from './map';
import { newEchoContext } from './echo-context';
import { t } from './i18n';

const engines = { chromium, firefox, webkit };

export type ImportArgs = {
  project: Project;
  config: OpenConfig;
  emit: (event: RunnerEvent) => void;
  /** アカウント id → 保存済みログイン状態。無いアカウントはログイン無しで開く */
  storages: Record<string, string>;
  filesDir?: string;
  /** 移した操作のファイルを消さない */
  keepCases?: boolean;
  /** 親からのコマンド（map:live で画面を映す・やめる） */
  onCommand?: (h: (cmd: RunnerCommand) => void) => void;
};

/**
 * 移し替えモード。今ある操作（cases/ の木）を根から葉への道ごとに裏のブラウザで再生し、各操作の前後の画面を
 * 探検と同じ形で捕まえて、core の importCases で遷移図の手にする。
 *
 * - 道ごとに新しいブラウザ（そのアカウントのログイン状態）で開始画面（/）を開き、根から順に走らせる。既に捕まえた操作は
 *   走らせるだけ（続きの操作のため）。道の終わりに、通った操作の後始末（finally）を葉から順に走らせる
 * - 人の操作を待つ手は再生できない（その操作は前の画面までで置き、後ろは「載せられなかった操作」になる）
 * - 開始画面がログイン画面なら何も移さない（loginWall）
 * - 手を走らせる前に import:step を出す。親が map:live を頼んでいる間は画面を map:frame で流す（左の欄「AI」で人が見る）
 */
export async function importCasesMode({ project, config, emit, storages, filesDir, keepCases, onCommand }: ImportArgs): Promise<void> {
  const baseUrl = config.baseUrl;
  const origin = new URL(baseUrl).origin;
  const paths = casePaths(project);
  const seen = new Map<string, ImportObservation>();
  const order: string[] = [];
  let browser: Browser | undefined;
  const noHuman = () => Promise.reject(new Error(t('人の操作を待つ手は、移し替えでは再生できません')));
  const live = liveFrames(config, emit, onCommand);
  try {
    browser = await engines[config.browser].launch({ headless: true });
    for (const p of paths) {
      const storageState = storages[p.account];
      const context = await newEchoContext(browser, {
        ...contextScreen(config),
        baseURL: baseUrl,
        storageState: storageState && fs.existsSync(storageState) ? storageState : undefined,
      }, config);
      const page = await context.newPage();
      live.follow(page);
      page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
      const values = chainValues(project, p.ids, crypto.randomBytes(2).toString('hex'));
      const ran: string[] = [];
      try {
        await page.goto('/', { timeout: config.stepTimeoutMs, waitUntil: 'domcontentloaded' });
        await settle(page, config.stepTimeoutMs);
        if (await isLoginWall(page, baseUrl, storageState)) {
          if (seen.size === 0 && order.length === 0) {
            emit({ type: 'import:done', loginWall: true, summary: null });
            return;
          }
          for (const id of p.ids) note(id, p.account, null, null, t('「{account}」の開始画面がログイン画面だった', { account: p.account }));
          continue;
        }
        let cur = await capture(page, context, 0, [], origin);
        let curIsStart = true;
        for (const id of p.ids) {
          const node = project.readNode(id);
          const steps = node.steps.map((s) => bindStep(s, values));
          const known = seen.get(id);
          let failed: string | undefined;
          for (let i = 0; i < steps.length; i++) {
            emit({ type: 'import:step', id, describe: steps[i].describe });
            try {
              await execWebStep(page, steps[i], config.stepTimeoutMs, i, () => undefined, noHuman, filesDir);
              await settle(page, Math.min(config.stepTimeoutMs, 8_000));
            } catch (e) {
              failed = t('{n} 手目「{describe}」: {error}', { n: i + 1, describe: steps[i].describe, error: e instanceof Error ? e.message : String(e) });
              break;
            }
          }
          ran.push(id);
          if (known) {
            if (failed) break;
            cur = await capture(page, context, 0, [], origin);
            curIsStart = false;
            continue;
          }
          if (failed) {
            note(id, p.account, cur, null, failed, curIsStart);
            break;
          }
          const after = await capture(page, context, 0, [], origin);
          note(id, p.account, cur, after, undefined, curIsStart);
          cur = after;
          curIsStart = false;
        }
        for (const id of p.ids) if (!seen.has(id)) note(id, p.account, null, null, t('前の操作が再生できなかった'));
      } finally {
        // 通った操作の後始末を葉から順に（失敗しても続ける）
        for (const id of [...ran].reverse()) {
          const node = project.readNode(id);
          for (const st of node.finally) {
            await execWebStep(page, bindStep(st, values), config.stepTimeoutMs, 0, () => undefined, noHuman, filesDir).catch(() => undefined);
          }
        }
        await context.close().catch(() => undefined);
      }
    }
    const observations = order.map((id) => seen.get(id)!);
    const summary = importCases(project, observations, { deleteCases: !keepCases });
    emit({ type: 'import:done', loginWall: false, summary });
  } finally {
    await browser?.close().catch(() => undefined);
  }

  function note(id: string, account: string, before: ImportObservation['before'], after: ImportObservation['after'], error?: string, beforeIsStart?: boolean): void {
    if (seen.has(id)) return;
    const o: ImportObservation = { id, account, before, after, ...(beforeIsStart ? { beforeIsStart: true } : {}), ...(error ? { error } : {}) };
    seen.set(id, o);
    order.push(id);
    emit({ type: 'import:node', id, status: before ? 'placed' : 'unplaced', ...(error ? { error } : {}) });
  }
}
