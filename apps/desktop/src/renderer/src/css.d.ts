// TypeScript 6 以降は型の無い副作用 import（`import './styles.css'`）が TS2882 になるので、
// CSS はモジュールとして宣言しておく（実体は vite が束ねる）。
declare module '*.css';
// 利用規約・プライバシーポリシーの本文（packages/core/legal/*.md）を文字列で取り込む
declare module '*.md?raw' {
  const text: string;
  export default text;
}
