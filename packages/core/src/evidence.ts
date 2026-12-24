/**
 * 証拠（録画・trace・スクショ・steps.jsonl）の置き場。
 *
 * 記録 DB の導入にあわせて、証拠はプロジェクト（リポジトリ）の runs/ ではなく
 * userData/evidence/<プロジェクトの鍵>/<runId>/<caseId>/ に置く。証拠は「資産」ではなく
 * この PC の「状態」で、リポジトリの中に数十 MB の動画を置かないため。
 * フォルダの形（<runId>/<caseId>/…）は従来の runs/ と同じなので、読む側のコードは変わらない。
 */
import path from 'node:path';
import { sessionKeys } from './branches';
import { Project } from './workspace';

export const EVIDENCE_DIR = 'evidence';

/** プロジェクトの鍵（branches.ts の sessionKeys().key。worktree を跨いで同じ値）。 */
export function projectKeyOf(projectRoot: string): string {
  return sessionKeys(projectRoot).key;
}

/** userData/evidence/<key> */
export function evidenceRoot(userDataDir: string, projectKey: string): string {
  return path.join(userDataDir, EVIDENCE_DIR, projectKey);
}

/** 記録 DB の evidence 行に書く location / パスの接頭辞（区切りは /）。 */
export function evidenceLocation(projectKey: string): { location: 'userData'; prefix: string } {
  return { location: 'userData', prefix: `${EVIDENCE_DIR}/${projectKey}` };
}

/** 証拠を userData に置く Project を開く。アプリと CLI はこれでプロジェクトを開く。 */
export function openProjectWithEvidence(
  projectRoot: string,
  userDataDir: string,
): { project: Project; key: string } {
  const key = projectKeyOf(projectRoot);
  return { project: new Project(projectRoot, { runsDir: evidenceRoot(userDataDir, key) }), key };
}
