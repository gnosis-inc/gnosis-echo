/** 1234 → 1.2k、1234567 → 1.2M */
export const tokens = (n: number) => {
  const one = (v: number) => v.toFixed(1).replace(/\.0$/, '');
  return n >= 1e6 ? `${one(n / 1e6)}M` : n >= 1e3 ? `${one(n / 1e3)}k` : String(n);
};
