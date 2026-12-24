// プライバシーポリシー改定のお知らせ帯: 「読む」で原本を開けたら既読にし、開けなければ帯を残す（#447）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readPrivacyNotice } from "../out-test/privacy-notice.js";

test("開けたら既読にする（開いた後に）", async () => {
  const calls = [];
  await readPrivacyNotice(
    async () => calls.push("open"),
    () => calls.push("seen"),
  );
  assert.deepEqual(calls, ["open", "seen"]);
});

test("開けなければ既読にしない", async () => {
  let seen = false;
  await readPrivacyNotice(
    async () => {
      throw new Error("no browser");
    },
    () => {
      seen = true;
    },
  );
  assert.equal(seen, false);
});
