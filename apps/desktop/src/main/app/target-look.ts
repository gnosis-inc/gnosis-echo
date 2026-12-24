/**
 * テスト先のアイコンの見た目（#1470）。この PC の設定にテスト先ごとに置く（リポジトリには書かない）。
 * stg と dev のように同じ favicon のテスト先を見分けられるよう、画像の差し替え・色相・白黒・文字の帯を持つ
 */
export type TargetLook = {
  /** 差し替えた画像（data:image の base64）。無ければ自動の favicon */
  image?: string;
  /** 色相を回す角度（-180〜180） */
  hue?: number;
  /** 白黒にする */
  gray?: boolean;
  /** アイコンの下に重ねる文字（4 文字まで） */
  text?: string;
  /** 文字の帯の色（#rrggbb） */
  band?: string;
};

export const LOOK_IMAGE_BYTES = 256 * 1024;
export const LOOK_TEXT_MAX = 4;
const DATA = /^data:image\/(png|jpeg|gif|webp|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const COLOR = /^#[0-9a-f]{6}$/i;

/** 画面から届いた値を確かめて、保存してよい形だけを返す。何も変えていなければ undefined（設定から消す） */
export function cleanTargetLook(raw: unknown): TargetLook | undefined {
  if (!raw || typeof raw !== 'object') return;
  const r = raw as Record<string, unknown>;
  const out: TargetLook = {};
  if (typeof r.image === 'string' && r.image.length <= LOOK_IMAGE_BYTES * 1.4 && DATA.test(r.image)) out.image = r.image;
  if (typeof r.hue === 'number' && Number.isFinite(r.hue)) {
    const hue = Math.round(Math.max(-180, Math.min(180, r.hue)));
    if (hue) out.hue = hue;
  }
  if (r.gray === true) out.gray = true;
  if (typeof r.text === 'string') {
    const text = [...r.text.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, LOOK_TEXT_MAX).join('');
    if (text) out.text = text;
  }
  if (out.text && typeof r.band === 'string' && COLOR.test(r.band)) out.band = r.band.toLowerCase();
  return Object.keys(out).length ? out : undefined;
}
