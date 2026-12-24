/**
 * YAML が読めなかったときの案内。LLM がよく落ちる 2 つ（引用符なしの {{…}} と、値の途中の「: 」）を、
 * 落ちた行を見て言い分ける。どちらか分からなければ両方を言う。
 */
import { t } from './i18n';

const BRACES = t('{{…}} を含む文は引用符で囲んでください（例: describe: "{{chat}} が出る"）');
const COLON = t('途中に「: 」を含む文は引用符で囲んでください（「: 」がキーの区切りと読まれるため。例: title: "テナント: A"）');

export function yamlHint(raw: string, err: unknown): string {
  const line = errorLine(raw, err);
  if (line === null) return `${BRACES}\n${COLON}`;
  const shown = t('（{no} 行目: {text}）', { no: line.no, text: line.text.trim() });
  if (line.text.includes('{{')) return `${BRACES}${shown}`;
  // 「キー: 値」の値の側にまだ「: 」がある（行頭の「- 」と、流れ形式の { キー: 値 } は 1 組ずつ外して見る）
  const value = line.text.replace(/^\s*-?\s*\{?\s*[^\s:{}]+:\s/, '');
  if (value !== line.text && /:\s/.test(value)) return `${COLON}${shown}`;
  return `${BRACES}\n${COLON}`;
}

function errorLine(raw: string, err: unknown): { no: number; text: string } | null {
  const pos = (err as { linePos?: Array<{ line: number }> } | null)?.linePos?.[0];
  if (!pos) return null;
  const text = raw.split(/\r?\n/)[pos.line - 1];
  return text === undefined ? null : { no: pos.line, text };
}
