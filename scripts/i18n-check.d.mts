export type I18nParts = Record<string, Record<string, string>>;
export function i18nProblems(opts: {
  roots: string[];
  skip?: string[];
  parts: I18nParts;
  shared?: I18nParts;
  allow?: Record<string, string[]>;
}): Record<'missing' | 'unused' | 'clash' | 'vars' | 'japaneseInEnglish' | 'left', string[]>;
