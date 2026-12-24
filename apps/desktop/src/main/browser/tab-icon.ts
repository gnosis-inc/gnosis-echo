// 左の欄のタブに出す favicon を data URL にする（画面の CSP は data: の画像しか出せない）
import { createHash } from 'node:crypto';

/** アイコンの上限。360px の PNG を 1 枚だけ置くサイトでは 40KB を超える */
export const ICON_LIMIT = 512 * 1024;
/** タブの状態にそのまま載せる data URL の長さの上限（状態は何度も送るので、超えるものは目印だけ載せる） */
const INLINE_LIMIT = 44 * 1024;

/** タブの状態に載せるもの: 小さければ画像そのもの、大きければ目印（画面が 1 度だけ取りに来る） */
export function tabIconState(icon: string | null): { icon?: string; iconKey?: string } {
  if (!icon) return {};
  return icon.length <= INLINE_LIMIT ? { icon } : { iconKey: createHash('sha256').update(icon).digest('hex').slice(0, 16) };
}

/** 候補を順に試し、最初に取れたアイコンを返す（取れなければ null） */
export async function firstIcon(urls: string[], load: (url: string) => Promise<string | null>): Promise<string | null> {
  for (const url of urls.slice(0, 6)) {
    const icon = await load(url);
    if (icon) return icon;
  }
  return null;
}

/** favicon を data URL に。画像でないもの・大きすぎるものは null */
export function iconDataUrl(data: Buffer, type: string): string | null {
  if (data.length === 0 || data.length > ICON_LIMIT) return null;
  const mime = type.split(';')[0].trim().toLowerCase();
  const sniffed = sniffImage(data);
  const kind = mime.startsWith('image/') ? mime : sniffed;
  if (!kind) return null;
  return `data:${kind};base64,${data.toString('base64')}`;
}

function sniffImage(b: Buffer): string | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00) return 'image/x-icon';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (/^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(b.subarray(0, 256).toString())) return 'image/svg+xml';
  return null;
}

/**
 * ページを移ったとき、前のページのアイコンを残すか。同じオリジンの http(s) のページの中なら残す。
 * Chromium はアイコンの候補（URL の並び）が前と同じだと page-favicon-updated を出さないので、
 * 同じサイトの中の移動・再読み込みで消すと戻らない。別のサイトなら候補が変わるので知らせ直される
 */
export function keepTabIcon(iconOrigin: string, navUrl: string): boolean {
  if (!iconOrigin) return false;
  try {
    const u = new URL(navUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === iconOrigin;
  } catch {
    return false;
  }
}
