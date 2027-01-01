-- 使った日: 日ごと（日本時間）に使った台数。
-- users = app_used の台数。0.2.10 から付く。窓を前に出して操作した日だけで、開いたまま放置した日は入らない
-- opened / opens = 起動した台数と回数。前の版にもあるが、開いたままの日・同意した最初の起動が抜けるので、users と続けて比べない
SELECT
  DATE(occurred_at, 'Asia/Tokyo') AS day,
  COUNT(DISTINCT IF(name = 'app_used', install_id, NULL)) AS users,
  COUNT(DISTINCT IF(name = 'app_opened', install_id, NULL)) AS opened,
  COUNT(DISTINCT IF(name = 'app_opened', event_id, NULL)) AS opens
FROM `gnosis-echo-prod.telemetry.events`
WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)
  AND name IN ('app_used', 'app_opened')
GROUP BY day
ORDER BY day
