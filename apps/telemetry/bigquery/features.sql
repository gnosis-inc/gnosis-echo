-- 使った機能: 週ごとに、各イベントを 1 回以上送った台数と回数。
-- detail は props の how（開き方・タブの出し方）か command（CLI のコマンド）。送らない人・開発起動は入らない
SELECT
  DATE_TRUNC(DATE(occurred_at), WEEK(MONDAY)) AS week,
  name,
  COALESCE(JSON_VALUE(props, '$.how'), JSON_VALUE(props, '$.command'), '') AS detail,
  COUNT(DISTINCT install_id) AS users,
  COUNT(DISTINCT event_id) AS times
FROM `gnosis-echo-prod.telemetry.events`
WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
GROUP BY week, name, detail
ORDER BY week DESC, users DESC, name
