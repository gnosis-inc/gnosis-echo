import { cookieAttrsOf, type CookieAttrs } from '@gnosis-echo/core';

/** CDP の応答と ExtraInfo は前後して届く。転送でも要求 id が同じなので、応答の順番で対応させる。 */
export class ResponseCookies {
  private pending = new Map<string, { headers: CookieAttrs[][]; responses: Array<(cookies: CookieAttrs[]) => void> }>();

  clear(): void { this.pending.clear(); }

  expect(key: string, apply: (cookies: CookieAttrs[]) => void): void {
    this.state(key).responses.push(apply);
    this.flush(key);
  }

  receive(key: string, headers: Record<string, string>): void {
    const value = Object.entries(headers).find(([name]) => name.toLowerCase() === 'set-cookie')?.[1];
    // キューには名前と属性だけを残す。生の Cookie の値は保持しない。
    this.state(key).headers.push(value ? cookieAttrsOf(String(value)) : []);
    this.flush(key);
  }

  private state(key: string) {
    let state = this.pending.get(key);
    if (!state) {
      if (this.pending.size >= 5000) this.pending.delete(this.pending.keys().next().value!);
      state = { headers: [], responses: [] };
      this.pending.set(key, state);
    }
    return state;
  }

  private flush(key: string): void {
    const state = this.pending.get(key)!;
    while (state.headers.length && state.responses.length) state.responses.shift()!(state.headers.shift()!);
    if (!state.headers.length && !state.responses.length) this.pending.delete(key);
  }
}
