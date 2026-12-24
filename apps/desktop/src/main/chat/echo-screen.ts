import type { AgentTool } from '../ai/ai-agent.ts';
import policy from './echo-screen-policy.json' with { type: 'json' };
import { currentLang } from '@gnosis-echo/core';
import { t } from '../i18n.ts';

/**
 * 会話の AI が、CLI にも専用の道具にも無い画面の機能を使う道具（echo_screen）。
 * 画面が呼ぶのと同じ関数（preload の api）を、同じ窓から呼ぶ。呼べるものは echo-screen-policy.json に 1 行ずつ書く:
 *   do    そのまま使える
 *   ask   人が確認の窓で許してから使う（同意・秘密・支払い・この PC のファイルやコマンド・外への書き込み・戻せない手）
 *         after 付きは、会話の返事が終わってから動かす（返事の途中では画面でもできない手）
 *   other AI からは呼べない（use に代わりの関数）
 * 会話の AI は対象のページの文も読むので、ask の確認は echo が出す窓で行い、AI には答えさせない。
 * electron に依存しない（node:test で確かめる）。呼ぶ所は app/echo-screen-run.ts
 */

export type ScreenRow = { how: 'do' | 'ask' | 'other'; args: string; ja: string; en: string; secret?: number; hide?: boolean; after?: boolean; use?: string };
const ROWS = policy.functions as Record<string, ScreenRow>;
const TYPES = policy.types as Record<string, string>;

/** 画面の関数を呼ぶ。値は JSON の文字（返すものが無ければ空） */
export type CallScreen = (name: string, args: unknown[], stopped: () => boolean) => Promise<string>;
/** 会話の返事が終わってから呼ぶ（結果は AI に返らない。できなければ echo が窓で知らせる） */
export type CallLater = (name: string, args: unknown[]) => void;
/** 人に確かめる。会話を止めたら窓を閉じて false */
export type AskPerson = (message: string, detail: string, stopped: () => boolean) => Promise<boolean>;

const MAX_OUTPUT = 20_000;
const MAX_DETAIL = 1_200;
/** 確認の窓・会話の行に中身を出さない項目 */
const SECRET_FIELD = /key|token|secret|password|credential/i;

const label = (r: ScreenRow) => (currentLang() === 'en' ? r.en : r.ja);
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}\n${t('…(以下省略)')}`);

function line(name: string, r: ScreenRow): string {
  const mark = r.how === 'ask' ? t('［人の確認］') : r.how === 'other' ? t('［呼べない。代わりに {name}］', { name: r.use ?? '-' }) : '';
  return `${name}(${r.args}) ${mark}${label(r)}`;
}

/** 使える関数の一覧。words があれば、名前か説明にどれかの語を含むものだけ。出てくる型の形も添える */
export function screenHelp(words: string): string {
  const keys = words.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = Object.entries(ROWS).filter(([name, r]) => !keys.length || keys.some((k) => `${name} ${r.ja} ${r.en}`.toLowerCase().includes(k)));
  if (!hit.length) return t('当てはまる機能がありません。query を空にすると全部の一覧が出ます');
  // 全部のときは名前と説明だけ（引数は query で絞って読む）
  if (!keys.length) return hit.map(([name, r]) => line(name, { ...r, args: r.args ? '…' : '' })).join('\n');
  const used = Object.entries(TYPES).filter(([name]) => hit.some(([, r]) => new RegExp(`\\b${name}\\b`).test(r.args)));
  return [...hit.map(([name, r]) => line(name, r)), ...used.map(([name, shape]) => `type ${name} = ${shape}`)].join('\n');
}

/** 確認の窓に出す引数。秘密は伏せる */
export function shownArgs(row: ScreenRow, args: unknown[]): string {
  const hide = (key: string, v: unknown) => (key && SECRET_FIELD.test(key) && typeof v === 'string' && v ? '***' : v);
  return args.map((a, i) => (row.secret === i ? '***' : (JSON.stringify(a, hide, 1) ?? 'null'))).join('\n');
}

export type EchoScreen = { call: CallScreen; later: CallLater; ask: AskPerson };

/** 会話 id が画面の機能の終わり・人の確認を待っている間だけ handsOff に入れる（待っているだけなので、頼んだ実行・ログインを始めてよい） */
export function screenHandsOff(screen: EchoScreen, handsOff: Set<string>, id: string): EchoScreen {
  // 呼び始める前に入れる（呼んだ先が、考え中かを最初に見る）
  const waiting = async <T>(work: () => Promise<T>): Promise<T> => {
    handsOff.add(id);
    try {
      return await work();
    } finally {
      handsOff.delete(id);
    }
  };
  return {
    later: screen.later,
    ask: (...a) => waiting(() => screen.ask(...a)),
    call: (...a) => waiting(() => screen.call(...a)),
  };
}

export function echoScreenTool(deps: {
  call: CallScreen;
  later: CallLater;
  ask: AskPerson;
  did: (text: string, ok: boolean) => void;
  stopped?: () => boolean;
  waited: (ms: number) => void;
  redact: (text: string) => string;
}): AgentTool<null> {
  const stopped = () => deps.stopped?.() ?? false;
  return {
    name: 'echo_screen',
    description:
      t('道具 echo（コマンド）に無い echo の画面の機能を使う。PR の確認の細かい操作・タスク・デプロイの承認・画面の表示・フォルダを開く・同意・秘密の登録・外部サービスの接続など。') +
      t('先に name を help にし、query に語を入れて関数名と引数を調べる。') +
      t('［人の確認］の付いたものは、echo が確認の窓を出し、人が許したときだけ動く'),
    parameters: {
      type: 'object',
      required: ['name', 'describe'],
      properties: {
        name: { type: 'string', description: t('関数の名前。一覧を見るなら help') },
        query: { type: 'string', description: t('help で絞る語（例: "task"、"支払い"）。空なら全部') },
        args: { type: 'array', items: {}, description: t('引数を順に並べた配列（例: ["https://example.com", {"title": "x"}]）') },
        describe: { type: 'string', description: t('利用者に見せる一言（「タスクの一覧を見る」等）') },
      },
    },
    run: async (i) => {
      const name = typeof i.name === 'string' ? i.name.trim() : '';
      if (name === 'help') return screenHelp(typeof i.query === 'string' ? i.query : '');
      const row = Object.hasOwn(ROWS, name) ? ROWS[name]! : null;
      if (!row) return `❌ ${t('{name} という機能はありません。name を help にして調べてください（コマンドにあるものは道具 echo を使う）', { name: name || '-' })}`;
      if (row.how === 'other') return `❌ ${t('{name} は AI からは呼べません。代わりに {use} を使ってください', { name, use: row.use ?? '-' })}`;
      const args = i.args ?? [];
      if (!Array.isArray(args)) return `❌ ${t('args は配列で渡してください')}`;
      if (args.length > 0 && !row.args) return `❌ ${t('{name} に引数はありません', { name })}`;
      const describe = (typeof i.describe === 'string' && i.describe.replace(/\s+/g, ' ').trim().slice(0, 200)) || label(row);
      const t0 = Date.now();
      try {
        if (row.how === 'ask') {
          const detail = [args.length ? clip(shownArgs(row, args), MAX_DETAIL) : '', t('AI の説明: {text}', { text: describe })].filter(Boolean).join('\n\n');
          if (!(await deps.ask(t('会話の AI からの頼み: {what}', { what: label(row) }), detail, stopped))) {
            deps.did(`${describe}: ${t('許可されませんでした')}`, false);
            return `❌ ${t('人が許可しませんでした。別のやり方で済ませようとせず、利用者に伝えてください')}`;
          }
        }
        if (stopped()) return `❌ ${t('止めました')}`;
        if (row.after) {
          deps.later(name, args);
          deps.did(describe, true);
          return `✅ ${t('この返事が終わったら動かします。続きの道具は使わず、返事を終えてください')}`;
        }
        const out = await deps.call(name, args, stopped);
        deps.did(describe, true);
        if (row.hide) return `✅ ${t('できました。中身は画面にだけ出します')}`;
        return `✅\n${clip(deps.redact(out), MAX_OUTPUT) || t('（結果なし）')}`;
      } catch (e) {
        const why = deps.redact(e instanceof Error ? e.message : String(e));
        deps.did(`${describe}: ${why.split('\n')[0]}`, false);
        return `❌ ${why}`;
      } finally {
        deps.waited(Date.now() - t0);
      }
    },
  };
}
