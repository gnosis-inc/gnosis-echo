// 性能の約束（scripts/perf.mjs）のための見張り。GNOSIS_ECHO_PERF=1 のときだけ動く（ふだんの起動では何もしない）。
// main プロセスの一番最初から、50 ミリ秒ごとの見張りがどれだけ遅れて呼ばれたか（main が固まっていた時間）の最大を取る。
// ウィンドウが出る前の同期処理（起動の途中の詰まり）も入れるため、ほかの何よりも先に読み込む。
if (process.env.GNOSIS_ECHO_PERF === '1') {
  const probe = { startedAt: performance.now(), maxLagMs: 0 };
  (globalThis as { __gnosisEchoPerf?: typeof probe }).__gnosisEchoPerf = probe;
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    probe.maxLagMs = Math.max(probe.maxLagMs, now - last - 50);
    last = now;
  }, 50).unref();
}
