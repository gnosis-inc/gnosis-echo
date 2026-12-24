import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, crashReporter, dialog, net, shell, type WebContents } from 'electron';
import { buildCrashReport, crashFrames, pendingCrashEntries, redactDiagnosticText, stackFingerprint, type CrashReport } from '@gnosis-echo/core';
import { t } from '../i18n.ts';
import { appDisplayName } from './app-name.ts';
import { crashReportUrl, crashReporting, markCrashReported } from './telemetry.ts';

// ---- クラッシュ情報 ----
// Crashpad のダンプはプロセスメモリ（= 画面に出ていた対象サービスの内容）を含み得るので
// どこにも送らない（uploadToServer:false）。異常終了の要約は crash-log.jsonl に残し、
// 利用者が「診断情報を書き出す」を選んだときだけ、伏せ字にした要約をファイルに書き出す。
// 「クラッシュの要約を送る」を on にした人の分だけ、許可リストに合う要約（core の crash-report.ts）を
// 受け口へ送り、受け口が公開の Issue にする。メッセージ本文・ダンプは送らない。対象ページのタブ（kind: tab）は送らない。

const LOG_MAX_LINES = 200;
const EXPORT_MAX_ENTRIES = 50;

type CrashEntry = {
  at: string;
  kind: string;
  reason?: string;
  exitCode?: number;
  errorName?: string;
  /** 伏せ字済み。書き出しには含めない（テスト内容が混ざり得るため）。 */
  message?: string;
  /** 伏せ字済みのスタックフレーム（"at ..." の行だけ）。 */
  frames?: string[];
  /** 送る用に整えた行（配布物の中のファイルと node: だけ。ほかは <external>） */
  appFrames?: string[];
  /** 送る用の指紋（関数の名前から作る。名前は送らない） */
  fingerprint?: string;
  /** 起きたときのアプリの版（送るときは今の版でなくこれを名乗る。無い古い記録は送らない） */
  version?: string;
  /** 記録した時点で送ってよかったか（on で、DO_NOT_TRACK・CI でもない）。違ったものは後で on になっても送らない */
  share?: boolean;
  /** 端末内だけの同意の識別子。外へ送らない */
  consentId?: string;
};

const logPath = () => path.join(app.getPath('userData'), 'diagnostics', 'crash-log.jsonl');
const redact = (s: string) => redactDiagnosticText(s, { home: os.homedir() });

function appendEntry(entry: CrashEntry): void {
  entry.version = app.getVersion();
  const consent = crashReporting();
  if (consent) {
    entry.share = true;
    entry.consentId = consent.consentId;
  }
  try {
    const file = logPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
    lines.push(JSON.stringify(entry));
    fs.writeFileSync(file, lines.slice(-LOG_MAX_LINES).join('\n') + '\n', 'utf8');
  } catch {
    // 記録の失敗でアプリを巻き込まない
  }
  scheduleSend();
}

// ---- 送る（on にした人だけ。届かなければ次の起動か次のクラッシュで送り直す）----

const SEND_MAX = 5;
let sendTimer: NodeJS.Timeout | null = null;
let sending = false;

function scheduleSend(): void {
  if (!app.isReady() || sendTimer) return;
  // main の例外は既定のダイアログが出るだけで落ちないことが多い。続けて起きた分をまとめて送る
  sendTimer = setTimeout(() => {
    sendTimer = null;
    void sendCrashReports();
  }, 3000);
  sendTimer.unref();
}

/** 送れていない要約を送る。app.whenReady() の後、利用状況の初期化の後に呼ぶ */
export async function sendCrashReports(): Promise<void> {
  const url = crashReportUrl();
  const state = crashReporting();
  if (!url || !state || sending) return;
  const pending = pendingCrashEntries(readEntries(), state.upTo, state.consentId);
  if (pending.length === 0) return;
  const batch = pending.slice(-SEND_MAX);
  const reports = batch
    .map((e) => buildCrashReport({ ...e, frames: e.appFrames }, { ...state.common, appVersion: e.version! }))
    .filter((r): r is CrashReport => r !== null);
  const last = batch[batch.length - 1]!.at;
  sending = true;
  try {
    if (reports.length > 0) {
      // 会社のプロキシ（PAC）を通すため Electron の net を使う
      const res = await net.fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reports }),
        signal: AbortSignal.any([state.signal, AbortSignal.timeout(10_000)]),
      });
      // 混雑・一時障害・タイムアウトは次の機会に送り直す。ほかの4xxは不正な記録として捨てる
      if (res.status >= 500 || res.status === 429 || res.status === 408) return;
    }
    // 5 件より前の分は送らずに捨てる（起動のたびに落ちる人で送りすぎない）
    markCrashReported(last, state.consentId);
  } catch {
    // 届かなければ次の機会に
  } finally {
    sending = false;
  }
}

/** echo 自身の画面か（対象ページのタブ・ポップアップは違う）。配布版の画面は file: で開く */
function isEchoUi(wc: WebContents): boolean {
  if (!BrowserWindow.getAllWindows().some((w) => w.webContents === wc)) return false;
  return !app.isPackaged || wc.getURL().startsWith('file:');
}

function readEntries(): CrashEntry[] {
  try {
    return fs
      .readFileSync(logPath(), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as CrashEntry);
  } catch {
    return [];
  }
}

function fromError(kind: string, err: unknown): CrashEntry {
  const e = err instanceof Error ? err : new Error(String(err));
  return {
    at: new Date().toISOString(),
    kind,
    errorName: e.name,
    message: redact(e.message).slice(0, 500),
    frames: (e.stack ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('at '))
      .slice(0, 20)
      .map(redact),
    appFrames: crashFrames(e.stack),
    fingerprint: stackFingerprint(kind, e.name, e.stack),
  };
}

/** app.whenReady() より前に呼ぶ。 */
export function startCrashCapture(): void {
  try {
    crashReporter.start({ productName: appDisplayName(app), uploadToServer: false, compress: true, ignoreSystemCrashHandler: false });
  } catch (e) {
    console.error('[crash] Crashpad の起動に失敗:', e);
  }
  // Monitor は既定の挙動（エラーダイアログ・終了）を変えずに観測だけする
  process.on('uncaughtExceptionMonitor', (err) => appendEntry(fromError('main-exception', err)));
  process.on('unhandledRejection', (reason) => {
    console.error('[main] unhandledRejection:', reason);
    appendEntry(fromError('main-rejection', reason));
  });
  app.on('render-process-gone', (_e, wc, d) => {
    if (d.reason === 'clean-exit') return;
    // 対象ページのタブが落ちたのは echo の不具合とは限らないので tab として残すだけ（送らない）
    appendEntry({ at: new Date().toISOString(), kind: isEchoUi(wc) ? 'renderer' : 'tab', reason: d.reason, exitCode: d.exitCode });
  });
  app.on('child-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    appendEntry({
      at: new Date().toISOString(),
      kind: `child:${d.type}`,
      reason: d.reason,
      exitCode: d.exitCode,
    });
  });
}

function dumpStats(): { count: number; totalBytes: number; newest?: string } {
  let count = 0;
  let totalBytes = 0;
  let newest = 0;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.dmp')) {
        const st = fs.statSync(p);
        count++;
        totalBytes += st.size;
        newest = Math.max(newest, st.mtimeMs);
      }
    }
  };
  walk(app.getPath('crashDumps'));
  return { count, totalBytes, newest: newest ? new Date(newest).toISOString() : undefined };
}

/** 書き出す中身。URL・メール・ホームのパスは伏せ、エラーメッセージ本文は入れない。 */
export function diagnosticsBundle(): object {
  return {
    note: t(
      'gnosis-echo の診断情報。対象サービスの URL・画面・スクショ・アカウント情報・テスト内容は含みません。エラーメッセージ本文とクラッシュダンプ本体も含めていません。',
    ),
    generatedAt: new Date().toISOString(),
    app: {
      version: app.getVersion(),
      packaged: app.isPackaged,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    os: { platform: process.platform, release: os.release(), arch: process.arch },
    crashes: readEntries()
      .slice(-EXPORT_MAX_ENTRIES)
      .map(({ message: _omit, appFrames: _same, fingerprint: _fp, version: _v, share: _s, consentId: _consent, ...rest }) => rest),
    dumps: dumpStats(),
  };
}

export async function exportDiagnostics(win: BrowserWindow | null): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const opts = {
    title: t('診断情報を書き出す'),
    defaultPath: path.join(app.getPath('downloads'), `gnosis-echo-diagnostics-${date}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  };
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return;
  fs.writeFileSync(r.filePath, JSON.stringify(diagnosticsBundle(), null, 2), 'utf8');
  shell.showItemInFolder(r.filePath);
}

export function revealCrashDumps(): void {
  const dir = app.getPath('crashDumps');
  fs.mkdirSync(dir, { recursive: true });
  void shell.openPath(dir);
}
