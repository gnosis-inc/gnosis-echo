-- 使った機能: 週ごとに、各イベントを 1 回以上送った台数と回数。
-- detail は props の how（開き方・タブの出し方）・by（実行の始め方、ブラウザを開いたのが人か自動か）・kind（AI の仕事の種類）・command（CLI のコマンド）。
-- 同じ名前でも、browser_opened・run_started は detail が空なら前の版の付け方（自動の分・断られた実行も入る）。送らない人・開発起動は入らない
SELECT
  DATE_TRUNC(DATE(occurred_at, 'Asia/Tokyo'), WEEK(MONDAY)) AS week,
  name,
  COALESCE(JSON_VALUE(props, '$.how'), JSON_VALUE(props, '$.by'), JSON_VALUE(props, '$.kind'), JSON_VALUE(props, '$.command'), '') AS detail,
  COUNT(DISTINCT install_id) AS users,
  COUNT(DISTINCT event_id) AS times
FROM `gnosis-echo-prod.telemetry.events`
WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
GROUP BY week, name, detail
ORDER BY week DESC, users DESC, name
