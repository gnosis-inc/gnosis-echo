import type { Page } from 'playwright';
import type { ScreenMark } from '@gnosis-echo/core';

type Role = Parameters<Page['getByRole']>[0];

/** 節の前提の目印を見る待ちの上限（#986）。まず 1 回見て、欠けていたときだけこの長さまで待つ */
export const NEEDS_WAIT_MS = 3000;

const timedOut = (e: unknown) => e instanceof Error && e.name === 'TimeoutError';

/**
 * 目印（役割＋名前）のうち、画面に見えていないもの。まず全部を 1 回見て、揃っていればすぐ返す（毎節待たない）。
 * 欠けていたものだけ、waitMs まで出るのを待ってから、全部を見直す（待つ間に消えたものも欠けにする）。
 * 画面を読めなかった（タブが閉じた等）ときは投げる。欠けと数えると、環境の問題が目印の選び違いの数に混ざる
 */
export async function missingMarks(page: Page, marks: readonly ScreenMark[], waitMs: number = NEEDS_WAIT_MS): Promise<ScreenMark[]> {
  const loc = (m: ScreenMark) => page.getByRole(m.role as Role, { name: m.name, exact: true }).first();
  const absent = async (list: readonly ScreenMark[]) =>
    (await Promise.all(list.map(async (m) => ((await loc(m).isVisible()) ? null : m)))).filter((m): m is ScreenMark => m !== null);
  const first = await absent(marks);
  if (first.length === 0 || waitMs <= 0) return first;
  await Promise.all(
    first.map((m) =>
      loc(m)
        .waitFor({ state: 'visible', timeout: waitMs })
        .catch((e: unknown) => {
          // 待ち切ったのは「出てこなかった」。それ以外（ページが閉じた等）は読めなかった
          if (!timedOut(e)) throw e;
        }),
    ),
  );
  return absent(marks);
}

/** 節を開いた端末の目印だけ（目印の devices は端末の条件。無ければ全部の端末） */
export function marksFor(marks: readonly ScreenMark[], device: string): ScreenMark[] {
  return marks.filter((m) => !m.devices || (m.devices as readonly string[]).includes(device));
}
