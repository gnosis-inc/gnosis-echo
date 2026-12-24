-- 配布物のダウンロード数。日・入口（dl = LP のボタン / update = 自動更新）・ファイル名（版を含む）ごとの回数だけを残す（IP アドレスや UA は残さない）
CREATE TABLE downloads (
  day TEXT NOT NULL,
  channel TEXT NOT NULL,
  file TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, channel, file)
);
