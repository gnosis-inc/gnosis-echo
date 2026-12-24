/**
 * ref コマンドの実装本体は core（ref-read.ts）へ移動した。
 * AI 生成（デスクトップの ✨）が同じ読み取り口・同じガードを使うため。
 * CLI からの利用面を変えないよう、ここで再輸出する。
 */
export {
  allowRefDir,
  listReferences,
  searchReferences,
  showReference,
  syncRefs,
  type RefEntry,
  type RefMatch,
  type RefShown,
} from '@gnosis-echo/core';
