-- 起動: 日ごとに起動した台数（app_opened を送った install_id の数）
SELECT DATE(occurred_at) AS day, COUNT(DISTINCT install_id) AS users, COUNT(DISTINCT event_id) AS opens
FROM `gnosis-echo-prod.telemetry.events`
WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 DAY)
  AND name = 'app_opened'
GROUP BY day
ORDER BY day
