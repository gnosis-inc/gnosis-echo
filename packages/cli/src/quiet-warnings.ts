/**
 * Node 22 の node:sqlite（実行記録の DB、core の record-store）は、読み込むと「SQLite is an experimental feature」の警告を
 * stderr に出す。CLI の出力（--json を読む AI・git のフック・人）を汚すので、この警告だけを黙らせる（bin.ts の最初の import。
 * ESM は import を順に評価するので、node:sqlite を読む前に置く）。ほかの警告はそのまま出す。
 */
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  const text = typeof warning === 'string' ? warning : warning?.message;
  if (typeof text === 'string' && /SQLite is an experimental feature/.test(text)) return;
  return (emit as (w: string | Error, ...r: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;

export {};
