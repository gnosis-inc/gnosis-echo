import {
  Project,
  listReferences,
  searchReferences,
  showReference,
  type FlatTest,
} from '@gnosis-echo/core';
import type { AiTool } from '@gnosis-echo/ai';
import { t } from '../i18n.ts';

/**
 * AI に頼む小さな仕事のうち、テストの組み立て（agent-job.ts のループ）と計画（ai-plan.ts）以外のもの。
 *
 * - 参照（ソース・設計書）を読む道具（ref_*）: 会話と組み立てのループが自分で使う（別の AI に下調べを任せない）
 * - 開始状態の説明: 計画と組み立てで同じ文を使う
 */

// ---- 参照を読む道具 ----
// 対象サービスの仕様・実装は画面（ariaSnapshot）だけでは分からないことが多い。
// 会話・組み立ての AI が ref_list / ref_search / ref_show で自分で読む。
// 以前は会話から別の AI（下調べ役）に任せてメモを受け取っていたが、その呼び出しが落ちると
// 何も読めず、問いの細部もメモで落ちたので、会話の AI が直接読む形にした（#716）。

export const RESEARCH_TOOLS: AiTool[] = [
  {
    name: 'ref_list',
    description: t('プロジェクトに宣言された参照（対象サービスのソース・設計資料）の一覧と利用可否を返す'),
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'ref_search',
    description: t('参照を横断して文字列検索する。UI 文言・aria-label・関数名などの実在確認に使う（最大100件）'),
    parameters: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: t('検索する文字列（部分一致・大文字小文字無視）') },
        ref: { type: 'string', description: t('参照 id で絞る（省略時は全参照）') },
        pathPrefix: { type: 'string', description: t('参照内の相対パス前方一致で絞る（例: features/admin）') },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'ref_show',
    description: t('参照内のファイルを読む（既定で最大400行）。ディレクトリならファイル一覧を返す'),
    parameters: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: t('参照 id') },
        path: { type: 'string', description: t('参照内の相対パス（省略でルート一覧）') },
        from: { type: 'integer', description: t('開始行（1始まり）') },
        to: { type: 'integer', description: t('終了行') },
      },
      additionalProperties: false,
    },
  },
];

/** 道具で読んだ中身（会話の画面で、行を開くと見える）。AI に返す文とは別に持つ */
export type ResearchExcerpt =
  | { kind: 'file'; path: string; from: number; total: number; text: string }
  | { kind: 'search'; text: string }
  | { kind: 'dir'; path: string; text: string };

export function runResearchTool(project: Project, name: string, args: Record<string, unknown>): string {
  return runResearchToolWithExcerpt(project, name, args).text;
}

/** runResearchTool と同じ文に、画面に見せる中身（読めたときだけ）を添える */
export function runResearchToolWithExcerpt(
  project: Project,
  name: string,
  args: Record<string, unknown>,
): { text: string; excerpt?: ResearchExcerpt } {
  try {
    if (name === 'ref_list') {
      const rows = listReferences(project).map(
        (e) =>
          `${e.ref.id}: ${e.available ? t('利用可') : t('利用不可')}${e.ref.note ? ` — ${e.ref.note}` : ''}${e.resolved ? '' : t('（Webページ・検索不可）')}`,
      );
      return { text: rows.join('\n') || t('参照は宣言されていません') };
    }
    if (name === 'ref_search') {
      const r = searchReferences(
        project,
        String(args.query ?? ''),
        args.ref ? String(args.ref) : undefined,
        args.pathPrefix ? String(args.pathPrefix) : undefined,
      );
      const lines = r.matches.map((m) => `${m.ref}:${m.file}:${m.line}: ${m.text}`);
      if (r.truncated) lines.push(t('…（100件で打ち切り。query か pathPrefix を絞る）'));
      const text = lines.join('\n') || t('一致なし');
      return { text, excerpt: { kind: 'search', text } };
    }
    if (name === 'ref_show') {
      const r = showReference(
        project,
        String(args.id ?? ''),
        args.path ? String(args.path) : undefined,
        args.from ? { from: Number(args.from), to: Number(args.to ?? Number(args.from) + 399) } : undefined,
      );
      const where = `${String(args.id ?? '')}${args.path ? `/${String(args.path)}` : ''}`;
      if (r.kind === 'dir') {
        const text = r.entries.map((e) => (e.dir ? e.name + '/' : e.name)).join('\n');
        return { text, excerpt: { kind: 'dir', path: where, text } };
      }
      return {
        text: `${t('（{from}〜{to}行 / 全{total}行）', { from: r.from, to: r.to, total: r.totalLines })}\n${r.content}`,
        excerpt: { kind: 'file', path: where, from: r.from, total: r.totalLines, text: r.content },
      };
    }
    return { text: t('未知のツール: {name}', { name }) };
  } catch (e) {
    // 調査の失敗は生成を止めない。エラー文をそのまま AI に返して別の手を探させる
    return { text: t('エラー: {error}', { error: e instanceof Error ? e.message : String(e) }) };
  }
}

/**
 * 参照の一覧（AI の材料に載せる形）。読めないものも理由つきで載せる（「未登録」と取り違えさせない）。
 * 宣言も自動の参照も無ければ空文字。
 */
export function referencesText(project: Project): string {
  return listReferences(project)
    .map((e) => {
      const state = !e.available
        ? e.blocked === 'needs-allow'
          ? t('（この PC では読めない: リポジトリの外。人が設定の参照で許可するまで読めない）')
          : e.blocked
            ? t('（この PC では読めない: 鍵の置き場・ホーム全体などは読まない）')
            : t('（この PC では読めない: 場所が見つからない）')
        : e.resolved
          ? ''
          : t('（Webページ・検索不可）');
      return `- ${e.ref.id}${e.ref.note ? `: ${e.ref.note}` : ''}${state}`;
    })
    .join('\n');
}

/** 開始状態の説明（経路の再生後か、トップページか）。計画と生成で同じ文を使う。 */
export function describeStart(pathContext: FlatTest | null): string {
  return pathContext
    ? `${t('テストは以下の操作を自動再生した後の状態から始まります（これらのステップは生成に含めないこと）:')}\n` +
        pathContext.steps.map((s, i) => `${i + 1}. ${s.step.describe}`).join('\n')
    : t('テストは対象サービスのトップページを開いた状態から始まります（最初のステップは goto にすること）。');
}
