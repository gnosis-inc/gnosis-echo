import { t } from '../i18n.ts';

/**
 * 別のもの（テスト・AI の確認・人のログイン）が動いている間の会話（#1725）。
 *
 * 同じブラウザを取り合うので画面を動かす手は出せないが、質問には答えられる。テストがログインを待って止まっている間に
 * 「そのアカウントを持っていたか」を聞けないと、待っている方も終わらない。そこで会話ごと断らず、読む道具だけを渡して答えさせる。
 * electron に依存しない（node:test で確かめる）
 */

/** 実行が人に頼んでいるログイン */
export type LoginWanted = { account: string; label: string; reason: 'missing' | 'expired'; title: string };

export type ChatBusy = {
  /** 会話ごと断るときの理由（CLI のタスク。操作の依頼なので、答えだけ返すと済んだように見える） */
  reason: string;
  /** いま何が動いているか（AI の材料） */
  detail: string;
  /** 実行が人のログインを待っている */
  login?: boolean;
};

/** 動いているものがある番で渡す道具。画面・設定・ファイル・git・外のサービスを変えないもの（echo は読むコマンドだけ通す） */
export const ANSWER_TOOLS: ReadonlySet<string> = new Set([
  'browser_read', 'browser_history', 'echo', 'ref_list', 'ref_search', 'ref_show', 'map_screen', 'note_list', 'ask_user', 'propose_plan', 'git_status', 'git_log',
]);

// 名前はテスト先のファイルの文。改行で材料の見出しを差し込ませない
const line = (s: string) => s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').slice(0, 300);

/** いま動いているものを 1 つ選んで言葉にする。無ければ null（会話は全部の道具を使える） */
export function chatBusy(s: { login: LoginWanted | null; reviewing: boolean; loggingIn: boolean; running: boolean }): ChatBusy | null {
  const reason = s.reviewing ? t('別の AI 操作またはテストが実行中です') : s.loggingIn ? t('ログイン中は AI と話せません') : s.running ? t('実行中は AI と話せません') : null;
  if (s.login) {
    const at = { title: line(s.login.title), label: line(s.login.label), id: line(s.login.account) };
    return {
      reason: reason ?? t('実行中は AI と話せません'),
      detail:
        s.login.reason === 'expired'
          ? t('テスト「{title}」が、アカウント「{label}」（id: {id}）のログインを利用者に頼んで待っている（echo に保存したログイン状態が切れていた）', at)
          : t('テスト「{title}」が、アカウント「{label}」（id: {id}）のログインを利用者に頼んで待っている（echo に保存したログイン状態が無い）', at),
      login: true,
    };
  }
  if (!reason) return null;
  if (s.loggingIn) return { reason, detail: t('利用者が、echo の中のブラウザでログインしているところ') };
  return { reason, detail: s.reviewing ? t('変更（PR など）の AI の確認が動いている') : t('テストが走っている') };
}

const LOGIN_HELP = () => t(`ログインを待っているアカウントを持っているか・どこにあるかを聞かれたら:
- まず「# アカウント」の印で、echo にログイン状態やパスワードが保存してあるかを答える。足りなければ echo の ["app", "logins"]（サイトごとの保存したログイン）と ["app", "authenticators"]（認証アプリの鍵とログイン ID）を見る
- 次に「# 参照」があれば ref_search でメールアドレスやアカウントの名前を探し、試験用のアカウントを作っている所（初期データ・手順書）を見つけて、ファイル名と行を伝える。パスワードの値は返事に書かず、書いてある場所だけを伝える
- echo に保存が無くても、利用者が別の場所に持っていることはある。「持っていない」と言い切らず、「echo には保存がありません」と、どこを見て分かったかを伝える
- 用意できないときは、待っている案内の「ログインしない」で先へ進めることを伝える（このログインが要るテストは、飛ばすか失敗になる）`);

/** この番が「答えるだけ」であることを AI に伝える材料 */
export function busyText(b: ChatBusy): string {
  return [
    t('# いま別のものが動いている（この番は、読んで答えるだけ）'),
    b.detail,
    t('同じブラウザを取り合うので、画面の操作・ログインの依頼・テストの実行・設定や遷移図や git の変更をする道具は、この番では渡していない。質問には、待たせずにいま答える。操作や変更を頼まれたら、できたことにせず、動いているものが終わってからもう一度頼むよう伝える'),
    ...(b.login ? [LOGIN_HELP()] : []),
  ].join('\n');
}
