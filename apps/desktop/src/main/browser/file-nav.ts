/**
 * 手元のファイル（file:）のページが、ページの中から別のファイルへ移る・別窓で開く・埋め込むのを止める（#1473）。
 * 手元の HTML（相手が作りうる中身）をタブで開いたとき、そのページが file:///…/.ssh/… などへ移ってタブに写し、
 * 会話の AI がそのタブを読むと手元のファイルが渡ってしまう。人が URL 欄に打った・echo が開いた移動（initiator が無い）は止めない。
 * ふつうの http(s) のページから file: へは Chromium が移らせないので、ここで見るのは file: のページの中からのものだけ
 */
export function blockedFileNavigation(target: string, from: string, byPage: boolean): boolean {
  if (!byPage || !/^file:/i.test(target)) return false;
  // 同じファイルの中（#見出しへの移動）は止めない
  const path = (u: string) => {
    try {
      const x = new URL(u);
      return x.protocol === 'file:' ? `${x.host}${x.pathname}` : null;
    } catch {
      return null;
    }
  };
  const to = path(target);
  return to === null || to !== path(from);
}
