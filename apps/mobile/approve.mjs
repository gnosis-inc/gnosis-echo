// CI の承認（#1440）: 生体認証を通したときだけ使えるこのスマホの鍵（iOS の Secure Enclave・Android の Keystore。EchoApprove）で、承認する中身に署名する。
// PC の echo は、人が 設定 → スマホ で認めた公開鍵で署名を確かめてから通す。ブラウザで開いたスマホ版にはこの鍵が無いので承認できない
import { read, toB64u, write } from './box.mjs';

const plugin = () => window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins.EchoApprove : null;
/** この端末で承認できるか（アプリの中だけ） */
export const canApprove = () => !!plugin();

/** 署名する文字列。PC の apps/desktop/src/main/app/mobile-work.ts の approvalText と同じ */
export async function approvalText({ box, id, challenge, plan, allowDestroy }) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(plan));
  return ['gnosis-echo-approve:1', box, id, challenge, toB64u(new Uint8Array(hash)), allowDestroy ? 'destroy' : 'keep'].join('\n');
}

/** 公開鍵を箱に置き、置けた鍵を返す（offered = 前に置けた鍵。同じなら通信しない）。指紋・顔の登録を変えると鍵が替わり、PC で認め直すまで承認できない */
export async function offerKey(link, offered) {
  const { pub } = await plugin().key();
  if (pub === offered) return pub;
  const cur = await read(link, 'approver.json');
  if (cur?.value?.pub === pub) return pub;
  await write(link, 'approver.json', { v: 1, pub }, cur?.generation);
  return pub;
}

/** 生体認証を通して署名し、PC に置く答えを返す。取り消し・使えないときは throw（code: CANCELLED / CHANGED / UNAVAILABLE） */
export async function approve(link, call, allowDestroy) {
  const text = await approvalText({ box: link.box, id: call.id, challenge: call.challenge, plan: call.plan, allowDestroy });
  const { sig } = await plugin().sign({ text, title: `${call.title} の CI を承認` });
  return { action: 'approve', allowDestroy, sig };
}
