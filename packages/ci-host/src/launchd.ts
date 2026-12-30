/**
 * macOS の launchd に、手元の CI を回す 3 つのエージェントを入れる・外す（`gnosis-echo ci install / uninstall`）。
 *
 * - runner 本体（ラベル = 設定の gitlab.label）: `gitlab-runner run --config <config.toml>`。自分では起きず
 *   （RunAtLoad / KeepAlive は false）、tick が kickstart / kill で動かす
 * - tick（<label>.tick）: 30 秒ごとに `ci tick`。本数を決めて runner に反映する
 * - sleep（<label>.sleep）: sleepwatcher がスリープの直前に `ci handoff` を呼ぶ。sleepwatcher は -s のコマンドが
 *   終わるまでスリープを待たせる（macOS が待つのは 30 秒ほど）。sleepwatcher が無ければ入れない
 *
 * runner の登録（config.toml）や docker の VM は使い手が用意する。ここは launchd への配線だけ。
 */
import fs from 'node:fs';
import path from 'node:path';
import { runCode as defaultRun, type RunCode } from './mac';

export interface AgentPlan {
  label: string;
  /** 何のためのエージェントか（呼び手が文を選ぶ） */
  role: 'runner' | 'tick' | 'sleep';
  args: string[];
  env: Record<string, string>;
  runAtLoad: boolean;
  keepAlive: boolean;
  /** 秒。定期に回すものだけ */
  interval?: number;
  log: string;
}

export interface InstallInput {
  /** 設定の gitlab.label */
  label: string;
  /** gitlab-runner の config.toml */
  runnerConfig: string;
  /** gitlab-runner の実行ファイル */
  gitlabRunner: string;
  /** `gnosis-echo` を呼ぶ引数の列（実行ファイルと入口） */
  cli: string[];
  /** ci-host.yaml の絶対パス */
  configFile: string;
  env: Record<string, string>;
  logDir: string;
  /** sleepwatcher の実行ファイル。無ければ null（sleep を入れない） */
  sleepwatcher: string | null;
}

/**
 * launchd のラベルとして使えるか。plist のファイル名にもなるので、英数字と . - _ だけにする
 * （/ や .. を通すと LaunchAgents の外のファイルを書き換え・消してしまう）
 */
export function validLabel(label: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(label) && !label.includes('..');
}

/** 入れる・外すエージェントのラベル（sleep は sleepwatcher の有無によらず外す側に含める） */
export function agentLabels(label: string): { runner: string; tick: string; sleep: string } {
  if (!validLabel(label)) throw new Error(`launchd のラベルに使えない文字があります: ${label}`);
  return { runner: label, tick: `${label}.tick`, sleep: `${label}.sleep` };
}

/** sh の 1 語にする（sleepwatcher -s はシェルの文字列で受け取る） */
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function planAgents(i: InstallInput): AgentPlan[] {
  const l = agentLabels(i.label);
  const ci = (sub: string) => [...i.cli, 'ci', sub, '--config', i.configFile];
  const plans: AgentPlan[] = [
    { label: l.runner, role: 'runner', args: [i.gitlabRunner, 'run', '--config', i.runnerConfig], env: i.env,
      runAtLoad: false, keepAlive: false, log: path.join(i.logDir, 'runner.log') },
    { label: l.tick, role: 'tick', args: ci('tick'), env: i.env, runAtLoad: true, keepAlive: false, interval: 30,
      log: path.join(i.logDir, 'tick.log') },
  ];
  if (i.sleepwatcher) {
    plans.push({ label: l.sleep, role: 'sleep', args: [i.sleepwatcher, '-s', ci('handoff').map(shellQuote).join(' ')], env: i.env,
      runAtLoad: true, keepAlive: true, log: path.join(i.logDir, 'sleep.log') });
  }
  return plans;
}

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function plistXml(p: AgentPlan): string {
  const str = (s: string) => `<string>${xml(s)}</string>`;
  const env = Object.entries(p.env).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    `  <key>Label</key>${str(p.label)}`,
    `  <key>ProgramArguments</key><array>${p.args.map(str).join('')}</array>`,
    `  <key>EnvironmentVariables</key><dict>${env}</dict>`,
    `  <key>RunAtLoad</key><${p.runAtLoad}/>`,
    `  <key>KeepAlive</key><${p.keepAlive}/>`,
    ...(p.interval ? [`  <key>StartInterval</key><integer>${p.interval}</integer>`] : []),
    `  <key>StandardOutPath</key>${str(p.log)}`,
    `  <key>StandardErrorPath</key>${str(p.log)}`,
    '</dict></plist>',
    '',
  ].join('\n');
}

const PROXY_VARS = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'];
/** デスクトップに同梱した CLI（Electron を node として動かす）を launchd から同じように呼ぶための変数 */
const CLI_VARS = ['ELECTRON_RUN_AS_NODE', 'GNOSIS_ECHO_PLAIN_NODE', 'GNOSIS_ECHO_USER_DATA', 'GNOSIS_ECHO_EDITION'];

/**
 * launchd のエージェントに渡す環境変数。launchd の PATH は /usr/bin:/bin などだけなので、今の PATH に Homebrew の
 * 置き場を足す（docker・gitlab-runner）。proxy は今のシェルの値を写す（CI に届くかの確認が proxy 経由でないと
 * 通らない環境がある）。同梱の CLI のときは、その動かし方の変数も渡す
 */
export function agentEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const have = (env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean);
  const out: Record<string, string> = {
    PATH: [...have, ...['/opt/homebrew/bin', '/usr/local/bin'].filter((d) => !have.includes(d))].join(':'),
  };
  const vars = [...PROXY_VARS, ...(env.ELECTRON_RUN_AS_NODE ? CLI_VARS : [])];
  for (const k of vars) if (env[k]) out[k] = env[k] as string;
  return out;
}

function domain(): string {
  return `gui/${process.getuid?.() ?? 0}`;
}

/** launchd に入っているか（`launchctl print` が 0 で終わるか） */
async function loaded(label: string, exec: RunCode): Promise<boolean> {
  return (await exec('launchctl', ['print', `${domain()}/${label}`])).code === 0;
}

/**
 * 入れた結果。same: 同じ中身で入っていたので触らなかった / installed: 書いて入れ直した / failed: launchd が受け付けない
 * （bootstrap が 0 以外で終わった。bootout も効かず古い登録が残っていると bootstrap が断るので、ここで分かる）
 */
export type InstallResult = { label: string; role: AgentPlan['role']; file: string; result: 'same' | 'installed' | 'failed' };

/**
 * plist を書いて launchd に入れる。同じ中身で既に入っているものは触らない（runner を入れ直すと走っているジョブが
 * 切れるので、何度流してもジョブを止めない）。中身が変わったものは bootout してから入れ直す
 */
export async function installAgents(plans: AgentPlan[], dir: string, opts: { exec?: RunCode } = {}): Promise<InstallResult[]> {
  const exec = opts.exec ?? defaultRun;
  fs.mkdirSync(dir, { recursive: true });
  const results: InstallResult[] = [];
  for (const p of plans) {
    const file = path.join(dir, `${p.label}.plist`);
    const text = plistXml(p);
    fs.mkdirSync(path.dirname(p.log), { recursive: true });
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (before === text && (await loaded(p.label, exec))) {
      results.push({ label: p.label, role: p.role, file, result: 'same' });
      continue;
    }
    await exec('launchctl', ['bootout', `${domain()}/${p.label}`]);
    fs.writeFileSync(file, text);
    // 入ったかは bootstrap の終了コードで見る。「入っているか」だけを見ると、bootout できずに残った古い登録を
    // 入れ直せたと取り違える
    const ok = (await exec('launchctl', ['bootstrap', domain(), file])).code === 0 && (await loaded(p.label, exec));
    // 入らなかったら plist を前の中身に戻す（無かったなら消す）。新しい中身を残すと、次の ci install が
    // 「同じ中身で入っている」と取り違え、古い登録のまま成功と言ってしまう
    if (!ok) {
      if (before === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, before);
    }
    results.push({ label: p.label, role: p.role, file, result: ok ? 'installed' : 'failed' });
  }
  return results;
}

/** 外した結果。removed: 外した / left: bootout しても launchd に残っている（plist は消した） */
export type UninstallResult = { removed: string[]; left: string[] };

/** 3 つを launchd から外し、plist を消す。runner の登録（config.toml）には触らない */
export async function uninstallAgents(label: string, dir: string, opts: { exec?: RunCode } = {}): Promise<UninstallResult> {
  const exec = opts.exec ?? defaultRun;
  const out: UninstallResult = { removed: [], left: [] };
  // sleep → tick → runner の順（先に runner を止めると、tick が起こし直すことがある）
  const l = agentLabels(label);
  for (const name of [l.sleep, l.tick, l.runner]) {
    const file = path.join(dir, `${name}.plist`);
    const was = fs.existsSync(file) || (await loaded(name, exec));
    await exec('launchctl', ['bootout', `${domain()}/${name}`]);
    fs.rmSync(file, { force: true });
    if (await loaded(name, exec)) out.left.push(name);
    else if (was) out.removed.push(name);
  }
  return out;
}

/** PATH から実行ファイルを探す。無ければ null */
export function findExecutable(name: string, dirs: string[]): string | null {
  for (const d of dirs) {
    const p = path.join(d, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* 次へ */
    }
  }
  return null;
}
