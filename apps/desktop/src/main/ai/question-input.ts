import { t } from '../i18n.ts';

/**
 * Some agent tool arguments contain the next XML parameter inside question.
 * Recover only the question/choices boundary and a complete JSON string array;
 * ordinary HTML/code in a question must remain untouched.
 */
export function readQuestionInput(question: unknown, choices: unknown): {
  question: string;
  choices: string[];
  error?: string;
} {
  const text = String(question ?? '').trim();
  const explicit = Array.isArray(choices) ? choices.filter((c): c is string => typeof c === 'string') : [];
  const boundary = /<\/(?:question|parameter)>\s*<parameter\s+name\s*=\s*["']choices["']\s*>/i.exec(text);
  if (!boundary) return { question: text, choices: explicit };

  const body = text.slice(0, boundary.index).replace(/^\s*(?:<question>|<parameter\s+name\s*=\s*["']question["']\s*>)/i, '').trim();
  const tail = text.slice(boundary.index + boundary[0].length).replace(/\s*<\/parameter>\s*$/i, '').trim();
  try {
    const recovered: unknown = JSON.parse(tail);
    if (!body || !Array.isArray(recovered) || !recovered.every((c) => typeof c === 'string')) throw new Error('invalid choices');
    return { question: body, choices: explicit.length ? explicit : recovered };
  } catch {
    return {
      question: text,
      choices: explicit,
      error: `❌ ${t('question に choices のタグが混入しています。question は質問本文だけ、choices は文字列の JSON 配列として別の引数に入れて呼び直してください。')}`,
    };
  }
}
