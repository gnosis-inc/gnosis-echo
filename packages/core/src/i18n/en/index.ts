// core の英語の辞書。まとまりごとにファイルを分け、ここで 1 つにまとめる（同じ見出しは同じ英語にする）
import a from './a';
import b from './b';

export const CORE_PARTS: Record<string, Record<string, string>> = { a, b };
