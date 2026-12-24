/**
 * URL 欄の入力を整える。欄は https:// 入りで始まるので、そこへ URL を貼ると
 * https://https://… になる。先頭で重なった http(s):// は最後の 1 つだけ残す。
 */
export function tidyUrlInput(value: string): string {
  return value.replace(/^\s*(?:https?:\/\/)+(?=https?:\/\/)/i, '');
}
