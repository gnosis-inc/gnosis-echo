import { t } from '../i18n.ts';

/**
 * echo の窓で走らせる 1 文。引数は JSON にして埋める（文の続きとして読まれない）。
 * 途中経過を受ける関数を取るもの（changeRemote）には、何もしない関数を渡す。画像（data:）は中身を落とす
 */
export function screenScript(name: string, args: unknown[]): string {
  const json = JSON.stringify(JSON.stringify(args)).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
  return `(async () => {
  const f = window.echo[${JSON.stringify(name)}];
  const args = JSON.parse(${json});
  const r = typeof f === 'function' ? await f(...(${name === 'changeRemote'} ? [() => {}] : args)) : f;
  return JSON.stringify(r, (_k, v) => (typeof v === 'string' && v.startsWith('data:') ? v.slice(0, 40) + '… (' + v.length + ')' : v)) ?? '';
})()`;
}

const LIMIT_MS = 10 * 60_000;

/** 終わり・止める依頼・時間切れのどれか早いもの（呼んだ先は止まらない。待つのをやめるだけ） */
export function untilStopped<T>(work: Promise<T>, stopped: () => boolean, limitMs = LIMIT_MS, everyMs = 300): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const why = stopped() ? t('止めました') : Date.now() - t0 > limitMs ? t('時間内に終わりませんでした') : '';
      if (!why) return;
      clearInterval(timer);
      reject(new Error(why));
    }, everyMs);
    work.then(resolve, reject).finally(() => clearInterval(timer));
  });
}
