import type { ReviewInputKind } from './types.ts';

/** Bounded, synthetic values. Never run a model-supplied payload. */
export const REVIEW_INPUT_VALUES: Record<ReviewInputKind, string> = {
  empty: '', whitespace: '   ', long: 'a'.repeat(512), format: 'echo-invalid', negative: '-1', special: '\'"<echo-probe>&',
};
