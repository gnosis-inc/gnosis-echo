/**
 * 結果の画面の「共有部分で失敗しています」を出すか（#1131）。純粋な関数だけ。
 * 節で書いたテストでは、記録の sourceNode はいつも節の key でテストの id と一致しないので、それでは判断できない。
 * 共有しているのは use で取り込んだ部分だけ: 遷移図の手・古い形の操作（handId が節の key と違う）と、
 * 入れ子で使い回したテスト（節の key が「外の節/中の節」。節の id に / は書けない）。
 */

type Step = { status: string; sourceNode?: string; handId?: string };

/** 落ちた手が共有部分にあればその手。無ければ null */
export function sharedFailure<S extends Step>(caseId: string, steps: S[]): S | null {
  const failed = steps.find((s) => s.status === 'failed');
  if (!failed?.sourceNode) return null;
  // handId の無い記録は古い形（cases/）のテストの実行。sourceNode が操作の id なので、テストの id と比べる
  if (failed.handId === undefined) return failed.sourceNode !== caseId ? failed : null;
  return failed.handId !== failed.sourceNode || failed.sourceNode.includes('/') ? failed : null;
}
