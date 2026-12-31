// カメラの映像から QR をそのまま読む（#1439）。写真を撮って選び直す手間を無くす
// 映像は端末の中だけで読み、どこにも送らない・残さない
let turn = 0, stream = null, timer;

/** video にカメラを映し、QR が読めたら found(text) を呼ぶ。found が false を返したら読み続ける。カメラが使えなければ throw */
export async function scan(video, found) {
  stop();
  const mine = ++turn;
  const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } } });
  // 待っている間に止められた（画面を離れた）
  if (mine !== turn) { s.getTracks().forEach(t => t.stop()); return; }
  stream = s;
  video.srcObject = s;
  await video.play().catch(() => {});
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tick = () => {
    if (mine !== turn) return;
    if (video.readyState >= 2 && video.videoWidth) {
      const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
      const w = canvas.width = Math.round(video.videoWidth * scale), h = canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, w, h);
      const text = jsQR(ctx.getImageData(0, 0, w, h).data, w, h)?.data;
      if (text && found(text) !== false) return stop();
    }
    timer = setTimeout(tick, 150);
  };
  tick();
}

/** カメラを止める（何度呼んでもよい） */
export function stop() {
  turn++;
  clearTimeout(timer);
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  for (const video of document.querySelectorAll('video.scan')) video.srcObject = null;
}
