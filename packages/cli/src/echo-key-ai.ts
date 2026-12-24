import { decodeEchoKey, ECHO_KEY_ENV, openEchoBox, EchoBoxError, SECRET_ENV_PREFIX, ORIGINS_ENV_PREFIX, TaskAgents, type CiBox, type ControlJudgeQuestion, type ControlJudgeVerdict, type EchoBoxFetch, type TaskReply, type TaskTurn } from '@gnosis-echo/core';
import { createProvider, judgeCheck, systemPrompt, type AiConnection } from '@gnosis-echo/ai';
import { t } from './i18n';

/**
 * アプリ無しで回す（設計: Notion「アプリ無しで回す: echo の鍵 1 本で秘密を取る」）。
 * 環境変数 GNOSIS_ECHO_KEY（アプリの 設定 → アカウント の「CI の鍵を作る」）があれば、その鍵の箱（テスト先 1 つ分）を開き、
 *   - AI の接続が入っていれば、expectAi とタスクの節の判断を、動いているアプリに頼まずこのプロセスで回す
 *     （箱の中の接続のうち GNOSIS_ECHO_AI_CONNECTION（接続の id か名前）のもの。無ければ最初のもの）
 *   - テストの秘密が入っていれば、ランナーへ環境変数（GNOSIS_ECHO_SECRET_<名前>・GNOSIS_ECHO_ORIGINS_<名前>）で渡す。
 *     使えるページの縛りは箱に入っているものをそのまま使う。同じ名前の環境変数を人が入れていればそちらが勝つ
 * 箱は作ったときのテスト先のもの。別のテスト先で使おうとしたら止める（別のテスト先の秘密を混ぜない）。
 * **キーと秘密はこのプロセスとランナーの中だけで使い、出力・結果に出さない。**
 */
export const ECHO_AI_CONNECTION_ENV = 'GNOSIS_ECHO_AI_CONNECTION';

export type EchoKeyRun = {
  /** 箱のテスト先の名前 */
  target: string;
  /** 使う AI の接続の名前（箱に AI の接続が無ければ無い）。キーは出さない */
  ai?: string;
  /** テストの秘密の数（名前・値は出さない） */
  secrets: number;
  judgeCheck: (q: ControlJudgeQuestion) => Promise<ControlJudgeVerdict>;
  taskTurn: (turn: TaskTurn) => Promise<TaskReply>;
  /** ランナーに足す環境変数（テストの秘密） */
  env: Record<string, string>;
};

const SECRET_NAME = /^[A-Za-z0-9_.-]+$/;

/** 箱のテストの秘密を、ランナーへ渡す環境変数にする。人が同じ名前を入れていれば足さない・予約名と形の違う名前は落とす */
export function secretsEnv(secrets: CiBox['secrets'], env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, s] of Object.entries(secrets ?? {})) {
    if (!SECRET_NAME.test(name) || name.toUpperCase().startsWith('GNOSIS_ECHO_') || typeof s?.value !== 'string' || !Array.isArray(s.origins)) continue;
    if (env[SECRET_ENV_PREFIX + name] !== undefined) continue;
    out[SECRET_ENV_PREFIX + name] = s.value;
    out[ORIGINS_ENV_PREFIX + name] = s.origins.filter((o) => typeof o === 'string').join(',');
  }
  return out;
}

/**
 * echo の鍵が無ければ null。鍵があって使えなければ { error }（黙ってアプリへ頼みに行かない。CI で何が足りないかを出して止める）
 */
export async function echoKeyRun(project: { root: string; name: string }, env: NodeJS.ProcessEnv = process.env, fetchFn?: EchoBoxFetch): Promise<EchoKeyRun | { error: string } | null> {
  const raw = env[ECHO_KEY_ENV];
  if (raw === undefined || raw.trim() === '') return null;
  const key = decodeEchoKey(raw);
  if (!key) return { error: t('環境変数 {env} の echo の鍵の形が正しくありません。アプリの 設定 → アカウント で作った鍵をそのまま入れてください', { env: ECHO_KEY_ENV }) };
  let box: CiBox;
  try {
    box = await openEchoBox(key, fetchFn);
  } catch (e) {
    return { error: e instanceof EchoBoxError ? e.message : t('echo の鍵で共有を開けませんでした') };
  }
  if (box.target !== project.name) return { error: t('この CI の鍵はテスト先「{target}」のものです（いまのテスト先は「{name}」）', { target: box.target, name: project.name }) };
  const conns: AiConnection[] = (box.ai ?? []).filter((c) => c && typeof c.apiKey === 'string' && c.apiKey && ['anthropic', 'openai', 'azure', 'compatible', 'bedrock', 'vertex'].includes(c.kind));
  const want = env[ECHO_AI_CONNECTION_ENV]?.trim();
  const conn = want ? conns.find((c) => c.id === want || c.label === want) : conns[0];
  if (want && !conn) return { error: t('この CI の鍵に AI の接続「{name}」がありません（{env}）', { name: want, env: ECHO_AI_CONNECTION_ENV }) };
  const noAi = t('この CI の鍵には AI の接続が入っていません。アプリで AI の接続を選んで CI の鍵を作り直してください');
  const ai = conn ? createProvider(conn) : null;
  const agents = new TaskAgents(() => (ai ? { ai } : { ai: null, reason: noAi }));
  const prompt = (id: 'task' | 'task-verdict', model: string) => systemPrompt(id, model, project.root);
  const secrets = secretsEnv(box.secrets, env);
  return {
    target: box.target,
    ...(conn ? { ai: conn.label } : {}),
    secrets: Object.keys(box.secrets ?? {}).length,
    judgeCheck: (q) => judgeCheck(ai, q, project.root, noAi),
    taskTurn: (turn) => agents.turn(turn, prompt),
    env: secrets,
  };
}
