/**
 * 共通のログインの既定のサイトを種類ごとに並べたもの。設定の画面が見出しごとに並べるのにも使うので、
 * 画面から読めるように依存を持たない
 */
/** 見出しの種類。言葉は画面が付ける（other は既定に無いサイト） */
export type CarrySiteGroup = 'login' | 'social' | 'dev' | 'other';

export const CARRY_SITE_GROUPS: readonly { readonly id: CarrySiteGroup; readonly sites: readonly string[] }[] = [
  // ソーシャルログイン・ID（「〜でログイン」）
  { id: 'login', sites: ['google.com', 'apple.com', 'microsoftonline.com', 'live.com', 'yahoo.co.jp', 'line.me'] },
  // SNS・チャット
  {
    id: 'social',
    sites: ['x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'threads.com', 'linkedin.com', 'tiktok.com', 'discord.com', 'slack.com'],
  },
  // 開発（リポジトリ・プレビューの保護・管理画面・デザイン）
  {
    id: 'dev',
    sites: [
      'github.com',
      'gitlab.com',
      'bitbucket.org',
      'atlassian.com',
      'vercel.com',
      'netlify.com',
      'cloudflare.com',
      'cloudflareaccess.com',
      'supabase.com',
      'figma.com',
      'notion.so',
    ],
  },
];
// Okta・Auth0 は入れない（テスト先そのもののログインに使われることが多く、アカウントごとに別の人で入りたい）

/** 一覧を見出しごとに分ける。既定に無いサイトは other に、人が足した順で */
export function groupCarrySites(sites: readonly string[]): { id: CarrySiteGroup; sites: string[] }[] {
  const known = new Set(CARRY_SITE_GROUPS.flatMap((g) => g.sites));
  const out = CARRY_SITE_GROUPS.map((g) => ({ id: g.id, sites: g.sites.filter((s) => sites.includes(s)) }));
  out.push({ id: 'other', sites: sites.filter((s) => !known.has(s)) });
  return out.filter((g) => g.sites.length > 0);
}
