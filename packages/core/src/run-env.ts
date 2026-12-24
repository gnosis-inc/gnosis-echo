import { t } from './i18n';
import { ENV_VALUE_PREFIX, envValuesUsed, type TestPlan } from './test-graph';

/**
 * 環境ごとの値（#1072）。テストの `{{env.名前}}` を、走らせる前にそろえる。
 * 環境変数 `GNOSIS_ECHO_ENV_<名前>` → project.yaml の `env` の順。同じテストを、環境変数を変えるだけで別の環境・データに当てる。
 * テストは受け取るもの（信頼しない）なので、接頭辞の付いた環境変数だけを見る（`{{env.GITHUB_TOKEN}}` で何でも読ませない）。
 * 秘密ではない値だけを扱う（証拠にそのまま残る）。秘密は fill の valueFrom
 *
 * 足りない値があれば problems に何をどこへ入れればよいかを返す（ブラウザを開く前に止める）
 */
export const ENV_VALUE_ENV_PREFIX = 'GNOSIS_ECHO_ENV_';

export function resolveEnvValues(
  plan: TestPlan,
  projectEnv: Record<string, string> | undefined,
  env: NodeJS.ProcessEnv = process.env,
): { values: Record<string, string>; problems: string[] } {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  for (const name of envValuesUsed(plan)) {
    const value = env[ENV_VALUE_ENV_PREFIX + name] ?? projectEnv?.[name];
    if (value === undefined) problems.push(t('環境の値「{name}」がありません。環境変数 {env} か、project.yaml の env に入れてください', { name, env: ENV_VALUE_ENV_PREFIX + name }));
    else values[ENV_VALUE_PREFIX + name] = value;
  }
  return { values, problems };
}
