// 互換の入口。実装は packages/code-review（docs/review/README.md）。
import { fileURLToPath } from 'node:url';
import { hidePaths } from '../packages/code-review/index.mjs';
import { codeReview } from '../packages/code-review/src/entry.mjs';
export * from '../packages/code-review/index.mjs';

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  codeReview().catch((e) => {
    console.error(hidePaths(e.message, '\0'));
    process.exit(1);
  });
}
