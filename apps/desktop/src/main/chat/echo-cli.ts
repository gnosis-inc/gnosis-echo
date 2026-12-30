import { parseArgv } from '@gnosis-echo/core';
import type { AgentTool } from '../ai/ai-agent.ts';
import policy from './echo-cli-policy.json' with { type: 'json' };
import { t } from '../i18n.ts';
import type { AskPerson } from './echo-screen.ts';

/**
 * 会話の AI が echo 自身を動かす道具（echo）。中身は同梱の CLI（gnosis-echo）を、いま開いているアプリにつないで走らせるだけ。
 * 画面・CLI・AI が同じ処理を通り、CLI に足した機能は echo-cli-policy.json に書けば AI からも使える。
 *
 * 会話の AI は対象のページの文も読む（書いてあることに従ってしまうかもしれない）ので、書いてあるものだけを通す:
 *   allow   通すコマンドと続きの語（空 = 続きの語で分けない）
 *   read    allow のうち、何も変えない手。別のものが動いている間の会話ではこれだけ通す（any = 続きに id などを書ける / exact = その語だけ）
 *   confirm allow のうち、消すと戻せない手。人が確認の窓で許してから走らせる
 *   human   人が確かめる・人の値が要る手（同意・秘密・この PC の外のファイル・戻せない手）。画面の機能（echo_screen）を人の確認つきで使わせる
 *   tool    会話の AI に専用の道具がある手
 *   outside 端末・CI から使うもの
 * electron に依存しない（node:test で確かめる）。起動は app/echo-cli-run.ts
 */

export type EchoCliResult = { code: number | null; stdout: string; stderr: string; ended?: 'stopped' | 'timeout' };
/** 同梱の CLI を走らせる。stopped = 会話を止める依頼が来たか（来たら CLI も止める） */
export type RunEchoCli = (args: string[], opts: { stdin?: string; stopped?: () => boolean; long: boolean }) => Promise<EchoCliResult>;

/** この PC のファイルを読む・書く、別のアプリ・テスト先を指す、秘密を渡すフラグ。AI の引数では受けない */
const REFUSED_FLAGS = ['out', 'image', 'project', 'app', 'config', 'input-file', 'key-env', 'key-stdin'];
/** 終わるまで AI を待たせる手（終わる前に AI が続きの手を起こすと、同じタブを取り合う） */
const WAITS = new Set(['app run', 'app explore']);
/** 会話が「考え中」でも始めてよい、AI が待つだけの手 */
const HANDS_OFF = new Set([...WAITS, 'review prepare']);
/** CLI から別のエージェントが頼んだ会話では通さない（push を含む） */
const AGENT_REFUSED = new Set(['git sync']);
const MAX_OUTPUT = 20_000;

/**
 * 会話 id が長い手を待っている間だけ handsOff に入れる（会話は考え中でも、待っているだけなので実行を始めてよい）。
 * 会話を止めた・待ちきれなかったら、頼んだ実行・探検も止める（CLI だけ止めても、アプリの中で続くので）
 */
export function waitingHandsOff(run: RunEchoCli, handsOff: Set<string>, id: string): RunEchoCli {
  return async (args, opts) => {
    if (!opts.long) return run(args, opts);
    handsOff.add(id);
    try {
      const r = await run(args, opts);
      if (r.ended && args[0] === 'app') await run(['app', 'cancel'], { long: false }).catch(() => undefined);
      return r;
    } finally {
      handsOff.delete(id);
    }
  };
}

export type EchoCommand = { args: string[]; key: string; handsOff: boolean; waits: boolean; confirm: boolean };

/** AI の引数を確かめる。通してよければ走らせる引数（足りない --wait は足す）、だめなら理由 */
export function checkEchoArgs(raw: unknown, opts: { fromAgent?: boolean; readOnly?: boolean } = {}): EchoCommand | { refused: string } {
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every((x) => typeof x === 'string')) return { refused: t('args は文字の配列で渡してください（例: ["app", "status"]）') };
  const args = [...(raw as string[])];
  if (args[0] === 'gnosis-echo') args.shift();
  // 読み方は CLI と同じ parseArgv（フラグの値に紛れた語を取り違えない）
  const { command, positional, flags } = parseArgv(args);
  if (!command || args[0] !== command || args.includes('--')) return { refused: t('コマンドを最初に書いてください（例: ["app", "status"]）。使い方は ["help", "<コマンド>"]') };
  const words = [command, ...positional];
  const keys = [1, 2, 3].filter((n) => n <= words.length).map((n) => words.slice(0, n).join(' '));
  const human = keys.find((k) => policy.human.includes(k));
  if (human) return { refused: t('{command} は人が確かめて行う手です。道具の echo_screen で同じ機能を探して頼むか、無ければ echo の画面で行うよう利用者に案内してください', { command: human }) };
  const tools = policy.tool as Record<string, string>;
  const own = keys.find((k) => Object.hasOwn(tools, k));
  if (own === 'run') return { refused: t('テストは ["app", "run", "--test", "<id>"] で、開いているアプリの中で走らせてください') };
  if (own) return { refused: t('{command} の代わりに、道具の {tool} を使ってください', { command: own, tool: tools[own]! }) };
  const allow = policy.allow as Record<string, string[]>;
  const subs = Object.hasOwn(allow, command) ? allow[command]! : null;
  if (!subs || (subs.length > 0 && positional[0] !== undefined && !subs.includes(positional[0]))) {
    return { refused: t('{command} は会話からは使えません。使い方は ["help"] か ["help", "<コマンド>"] で確かめてください', { command: words.slice(0, 2).join(' ') }) };
  }
  const key = subs.length > 0 && positional[0] ? `${command} ${positional[0]}` : command;
  if (opts.readOnly && !keys.some((k) => policy.read.any.includes(k)) && !policy.read.exact.includes(words.join(' '))) {
    return { refused: t('いまは別のものが動いているので、{command} は使えません。終わってからもう一度頼むよう、利用者に伝えてください', { command: key }) };
  }
  if (opts.fromAgent && AGENT_REFUSED.has(key)) return { refused: t('別のエージェントに頼まれた会話では、{command} は使えません', { command: key }) };
  // 別のテスト先を裏で走らせるのは app run だけの機能
  const flag = REFUSED_FLAGS.find((f) => f in flags && !(f === 'project' && key === 'app run'));
  if (flag) return { refused: t('--{flag} は会話からは使えません', { flag }) };
  if ('file' in flags && flags.file !== '-') return { refused: t('--file でこの PC のファイルは読めません。中身を stdin に書き、--file - か --stdin を付けてください') };
  const waits = WAITS.has(key);
  if (waits && flags.wait !== true) args.push('--wait');
  return { args, key, handsOff: HANDS_OFF.has(key), waits, confirm: keys.some((k) => policy.confirm.includes(k)) };
}

function clip(text: string): string {
  return text.length <= MAX_OUTPUT ? text : `${text.slice(0, MAX_OUTPUT)}\n${t('…(以下省略)')}`;
}

export function echoCliTool(deps: {
  run: RunEchoCli;
  /** 戻せない手を人に確かめる。無ければ、その手は断る */
  ask?: AskPerson;
  /** 会話に 1 行残す */
  did: (text: string, ok: boolean) => void;
  fromAgent?: boolean;
  /** 別のものが動いている間の会話（何も変えないコマンドだけ通す） */
  readOnly?: boolean;
  stopped?: () => boolean;
  /** 待っていた時間（会話の時間の上限から引く） */
  waited: (ms: number) => void;
  /** AI に返す前に秘密を伏せる */
  redact: (text: string) => string;
}): AgentTool<null> {
  return {
    name: 'echo',
    description:
      t('echo 自身の機能を使う（利用者が画面でするのと同じこと）。中身は gnosis-echo のコマンド。') +
      t('テストの実行 app run・探検 app explore・時刻のきっかけ app schedule・設定 app settings・テスト先の設定 app config・AI の接続 app ai・更新 app update・アカウント app account・同期 app sync・仕事 app jobs / 実行の一覧と結果 runs・show・失敗の判定 diagnose / ') +
      t('テスト list・test、遷移図 model、気づき notes、確認項目 review、変更 changes / 誰として使うか accounts、受信口 inbox、ファイル files、参照 ref、接続 connect・net、シークレットの名前 secret / ') +
      t('タブ・お気に入り・通信・条件・監査 browser、差分・取り込み・退避 git、手元の CI ci。') +
      t('書き方が分からないときは先に ["help", "<コマンド>"] を読む。app run と app explore は終わるまで待って結果を返す'),
    parameters: {
      type: 'object',
      required: ['args', 'describe'],
      properties: {
        args: { type: 'array', items: { type: 'string' }, description: t('コマンドと引数を 1 語ずつ（例: ["app", "run", "--test", "login"]）。シェルは通らない') },
        describe: { type: 'string', description: t('利用者に見せる一言（「ログインのテストを走らせる」等）') },
        stdin: { type: 'string', description: t('標準入力に渡す中身（test add --stdin の YAML 等）') },
      },
    },
    run: async (i) => {
      const cmd = checkEchoArgs(i.args, { fromAgent: deps.fromAgent, readOnly: deps.readOnly });
      if ('refused' in cmd) return `❌ ${cmd.refused}`;
      const describe = (typeof i.describe === 'string' && i.describe.trim()) || cmd.key;
      const t0 = Date.now();
      if (cmd.confirm) {
        const stopped = () => deps.stopped?.() ?? false;
        const detail = `gnosis-echo ${cmd.args.join(' ')}\n\n${t('AI の説明: {text}', { text: describe.replace(/\s+/g, ' ').slice(0, 200) })}`;
        const allowed = (await deps.ask?.(t('会話の AI からの頼み: 消すと戻せない操作をする'), detail, stopped)) ?? false;
        deps.waited(Date.now() - t0);
        if (!allowed) {
          deps.did(`${describe}: ${t('許可されませんでした')}`, false);
          return `❌ ${t('人が許可しませんでした。別のやり方で済ませようとせず、利用者に伝えてください')}`;
        }
      }
      const started = Date.now();
      let r: EchoCliResult;
      try {
        r = await deps.run(cmd.args, { ...(typeof i.stdin === 'string' ? { stdin: i.stdin } : {}), stopped: deps.stopped, long: cmd.handsOff });
      } finally {
        if (cmd.handsOff) deps.waited(Date.now() - started);
      }
      const ok = r.code === 0 && !r.ended;
      const stdout = deps.redact(r.stdout).trim();
      const stderr = deps.redact(r.stderr).trim();
      const why = r.ended === 'stopped' ? t('止めました') : r.ended === 'timeout' ? t('時間内に終わりませんでした') : '';
      // 使い方を読んだだけの行は会話に残さない
      if (cmd.key !== 'help' || !ok) deps.did(ok ? describe : `${describe}: ${why || (stderr || stdout).split('\n')[0] || t('できませんでした')}`, ok);
      const body = [stdout, stderr].filter(Boolean).join('\n\n');
      return `${ok ? '✅' : '❌'} ${why || t('終了コード {code}', { code: r.code ?? '-' })}\n${clip(body) || t('（結果なし）')}`;
    },
  };
}
