import fs from 'node:fs';
import path from 'node:path';
import type { Download, Locator, Page } from 'playwright';
import { extractFileText, type FileKind } from '@gnosis-echo/core';
import { pdfText } from '../pdf-text';
import { t } from '../i18n';

/** 取り出した中身。読めなかったら error に理由。 */
export type FileContent = { kind?: FileKind; text?: string; error?: string; incomplete?: boolean };

/** 受け取ったファイル1つ。 */
export type ReceivedFile = {
  /** 対象サービスが付けたファイル名。 */
  name: string;
  /** 手元の場所。 */
  abs: string;
  /** 証跡として残したときの、ケースのフォルダからの相対パス（downloads/…）。 */
  rel?: string;
  bytes: number;
  content: FileContent;
};

/**
 * 取り出した中身を置くフォルダ（ケースのフォルダからの相対）。downloads/<名前> の中身が
 * downloads-text/<名前>.json に入る。結果の画面は、確認に使ったのと同じ中身をこれで見せる
 *（PDF を読む部品はランナーにしか無い）。
 */
export const DOWNLOAD_TEXT_DIR = 'downloads-text';

/**
 * テスト1件ぶんのダウンロードの受け取り口。download ステップで受け取ったファイルを持ち、
 * 後ろの expectDownload はいちばん新しい1つを確かめる。
 *
 * dir があれば証跡として <ケース>/downloads/ に保存する。無ければ（記録・探検で経路を再生するとき）
 * Playwright の一時ファイルのまま使い、ブラウザを閉じれば消える。
 */
export class DownloadBox {
  last: ReceivedFile | undefined;

  constructor(
    private readonly dir?: string,
    /** dir の親（ケースのフォルダ）。rel を作るのに使う。 */
    private readonly caseDir?: string,
  ) {}

  /** 要素を押して始まるダウンロードを受け取る。新しいタブで始まるものも拾う。 */
  async receive(page: Page, locator: Locator, timeoutMs: number): Promise<ReceivedFile> {
    // click より先に待ちを仕掛ける。時間切れの reject は値として受け取る
    //（誰も await していない瞬間に reject するとランナーごと落ちる。upload の filechooser と同じ）
    const started: Promise<Download | Error> = waitForDownload(page, timeoutMs).catch((e: unknown) =>
      e instanceof Error ? e : new Error(String(e)),
    );
    await locator.click({ timeout: timeoutMs });
    const download = await started;
    if (download instanceof Error) {
      throw new Error(
        t('押しましたがダウンロードが始まりませんでした（{s} 秒待ちました）。ファイルの用意に時間がかかるなら待ち上限を延ばしてください', {
          s: Math.round(timeoutMs / 1000),
        }),
      );
    }
    return this.save(download);
  }

  /**
   * 始まったダウンロードを受け取って置き、中身を読む（タスクの節の AI が押して始まったものもここで受け取る）。
   * keep が偽なら（受け取り終えたときに、頼んだ節がもう終わっていた）ファイルは置くが、いちばん新しい受け取り（last）にはしない
   * （後ろの手の expectDownload が、遅れて終わった前の節のファイルを見ない）
   */
  async save(download: Download, keep: () => boolean = () => true): Promise<ReceivedFile> {
    const failure = await download.failure();
    if (failure) throw new Error(t('ダウンロードに失敗しました: {failure}', { failure }));
    const name = download.suggestedFilename() || 'download';
    let abs: string;
    let rel: string | undefined;
    if (this.dir) {
      fs.mkdirSync(this.dir, { recursive: true });
      abs = path.join(this.dir, uniqueFileName(this.dir, safeFileName(name)));
      await download.saveAs(abs);
      rel = this.caseDir ? path.relative(this.caseDir, abs).split(path.sep).join('/') : undefined;
    } else {
      abs = await download.path();
    }
    const content = await readContent(abs, name);
    if (this.dir && this.caseDir) {
      const textDir = path.join(this.caseDir, DOWNLOAD_TEXT_DIR);
      fs.mkdirSync(textDir, { recursive: true });
      fs.writeFileSync(path.join(textDir, `${path.basename(abs)}.json`), JSON.stringify({ name, ...content }), 'utf8');
    }
    const file: ReceivedFile = { name, abs, rel, bytes: fs.statSync(abs).size, content };
    if (keep()) this.last = file;
    return file;
  }
}

/** 今のタブと、これから開くタブのどれかで最初に始まるダウンロードを待つ。 */
function waitForDownload(page: Page, timeoutMs: number): Promise<Download> {
  const context = page.context();
  return new Promise<Download>((resolve, reject) => {
    const watched = new Set<Page>();
    const onDownload = (d: Download) => {
      cleanup();
      resolve(d);
    };
    const watch = (p: Page) => {
      if (watched.has(p)) return;
      watched.add(p);
      p.on('download', onDownload);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeoutMs);
    function cleanup() {
      clearTimeout(timer);
      context.off('page', watch);
      for (const p of watched) p.off('download', onDownload);
    }
    for (const p of context.pages()) watch(p);
    context.on('page', watch);
  });
}

/** 対象サービスが付けた名前は信用しない（区切り文字・制御文字・先頭のドット）。 */
export function safeFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  // Windows の path.basename は「a:b」をドライブ文字と見て a を落とすので、区切りは posix で見る
  const s = path.posix.basename(name.replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/^\.+/, '');
  return s.slice(0, 120) || 'download';
}

/** 同じテストで同じ名前を2回受け取ったら「名前 (2).csv」にする。 */
function uniqueFileName(dir: string, name: string): string {
  if (!fs.existsSync(path.join(dir, name))) return name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; ; i++) {
    const candidate = `${stem} (${i})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

/**
 * ファイルの中の文字。形式は中身で見分ける（CSV・テキスト・HTML・RTF、Excel / Word / PowerPoint の新旧、
 * PDF、OpenDocument、zip の中身）。読めないものは理由を error に入れる（確認で中身を使うときだけ失敗にする）。
 */
export async function readContent(abs: string, name?: string): Promise<FileContent> {
  try {
    return await extractFileText(new Uint8Array(fs.readFileSync(abs)), { name, pdfText });
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** 失敗の文に添える中身の冒頭（何が入っていたかが分からないと直せない）。 */
export function excerpt(text: string, max = 200): string {
  const one = text.replace(/\r\n?/g, '\n').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}
