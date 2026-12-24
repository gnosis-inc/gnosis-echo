/**
 * echo のタブの録画の中で、絵が占める大きさ（#1192）。
 *
 * 録画（Playwright の screencast）は、届いた絵が枠より小さいと左上に置いて残りを灰色で埋める。
 * echo のタブは人の窓の一部なので、1280×720 のふりをさせても、届く絵はタブの実寸（例 800×450）に縮んだもの。
 * 枠の大きさは録画を始める前に決めるしかなく（止めて始め直すと録画が 1 コマで終わる）、絵の大きさはタブ次第。
 * そこで録画と一緒に届く絵の大きさを見ておき、結果に残す。画面はその範囲だけを切り出して見せる
 */
export class FrameSizeWatch {
  /** 見た絵の大きさの最大（タブの大きさが途中で変わっても、絵の入りうる範囲を全部含める） */
  private width = 0;
  private height = 0;

  /** screencast の onFrame に渡す（JPEG の頭を読むだけ。重い処理はしない） */
  readonly onFrame = ({ data }: { data: Buffer }) => {
    const size = jpegSize(data);
    if (!size) return;
    this.width = Math.max(this.width, size.width);
    this.height = Math.max(this.height, size.height);
  };

  /** 枠より小さい絵だったときだけ、その大きさ（枠いっぱいなら切り出す必要が無いので undefined） */
  frameIn(video: { width: number; height: number }): { width: number; height: number } | undefined {
    return contentFrame({ width: this.width, height: this.height }, video);
  }
}

/** 録画の枠（video）の中で絵が占める大きさ。絵を見ていない・枠いっぱいなら undefined */
export function contentFrame(seen: { width: number; height: number }, video: { width: number; height: number }): { width: number; height: number } | undefined {
  if (!(seen.width > 0 && seen.height > 0)) return undefined;
  const width = Math.min(seen.width, video.width);
  const height = Math.min(seen.height, video.height);
  // 1〜2px の差は録画の偶数への丸め。切り出さない
  if (video.width - width <= 2 && video.height - height <= 2) return undefined;
  return { width, height };
}

/** JPEG の頭（SOF）から幅と高さを読む。JPEG でなければ undefined */
export function jpegSize(buf: Buffer): { width: number; height: number } | undefined {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return undefined;
    const marker = buf[i + 1];
    // SOF0〜SOF15（DHT=C4・JPG=C8・DAC=CC は除く）に大きさがある
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return undefined;
}
