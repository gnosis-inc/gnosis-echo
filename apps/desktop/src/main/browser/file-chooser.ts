/**
 * ページのファイル選択（<input type=file>）を echo が受けて、files/ から開く OS の選択画面にする（#1119）。
 * ここは electron に触らない部分（欄の条件 → 選択画面の指定・外から動かされているか）。node:test で確かめる
 */

/** ページの欄の条件（CDP で欄から読む） */
export type ChooserInput = { multiple: boolean; directory: boolean; accept: string };

type Filter = { name: string; extensions: string[] };
export type ChooserDialog = { properties: Array<'openFile' | 'openDirectory' | 'multiSelections'>; filters?: Filter[] };

/** 欄から条件を読む関数（Runtime.callFunctionOn で欄を this にして呼ぶ） */
export const CHOOSER_INPUT_JS = `function () {
  return { multiple: !!this.multiple, directory: !!this.webkitdirectory, accept: String(this.accept || '') };
}`;

/** 欄をもう一度押す（フォルダの欄を、横取りを外したいつもの選択画面で開き直す）。選択画面が閉じる（change / cancel）まで待つ */
export const CHOOSER_REOPEN_JS = `function () {
  return new Promise((resolve) => {
    const done = () => {
      this.removeEventListener('change', done);
      this.removeEventListener('cancel', done);
      resolve(true);
    };
    this.addEventListener('change', done);
    this.addEventListener('cancel', done);
    this.click();
  });
}`;

/** 取り消したことをページへ知らせる（ふつうの選択画面と同じく、欄に cancel を送る） */
export const CHOOSER_CANCEL_JS = `function () { this.dispatchEvent(new Event('cancel', { bubbles: true })); }`;

/** accept の MIME の主な種類 → 拡張子（選択画面の絞り込みは拡張子でしか書けない） */
const MIME_EXTENSIONS: Record<string, string[]> = {
  'image/*': ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'heif', 'avif', 'tif', 'tiff', 'ico'],
  'video/*': ['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv'],
  'audio/*': ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
  'text/*': ['txt', 'csv', 'tsv', 'md', 'html', 'htm', 'xml', 'json'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
  'application/json': ['json'],
  'application/zip': ['zip'],
  'text/csv': ['csv'],
  'text/plain': ['txt'],
  'application/vnd.ms-excel': ['xls'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/msword': ['doc'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.ms-powerpoint': ['ppt'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
};

/**
 * accept → 選択画面の絞り込み。読めない種類が 1 つでもあれば絞らない（選べないファイルを作らない）。
 * 絞るときも「すべてのファイル」を後ろに足す（ふつうの選択画面と同じく、人が外せる）
 */
export function acceptFilters(accept: string, allLabel: string, acceptLabel: string): Filter[] | undefined {
  const parts = accept.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return undefined;
  const ext = new Set<string>();
  for (const p of parts) {
    if (/^\.[a-z0-9]+$/.test(p)) ext.add(p.slice(1));
    else if (MIME_EXTENSIONS[p]) for (const e of MIME_EXTENSIONS[p]) ext.add(e);
    else return undefined;
  }
  return [{ name: acceptLabel, extensions: [...ext] }, { name: allLabel, extensions: ['*'] }];
}

/** 欄の条件 → 選択画面の指定（フォルダの欄は browser-host がいつもの選択画面に任せる。ここはフォルダを選ばせる形だけ返す） */
export function chooserDialog(input: ChooserInput, labels: { all: string; accept: string }): ChooserDialog {
  if (input.directory) return { properties: ['openDirectory'] };
  const filters = acceptFilters(input.accept, labels.all, labels.accept);
  return { properties: input.multiple ? ['openFile', 'multiSelections'] : ['openFile'], ...(filters ? { filters } : {}) };
}

/**
 * echo が外から CDP で動かされているか（echo 自身を試す Playwright、echo が試す Electron アプリとして開いたとき）。
 * そのときはページのファイル選択を横取りしない（外の Playwright も同じ知らせを受けて欄を埋める。両方が受けると二重になる）
 */
export function drivenFromOutside(argv: readonly string[]): boolean {
  return argv.some((a) => a === '--remote-debugging-pipe' || a.startsWith('--remote-debugging-port'));
}
