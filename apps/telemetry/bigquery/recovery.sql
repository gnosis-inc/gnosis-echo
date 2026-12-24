-- #944 復旧後の観察。期間は UTC、台数は人数ではない。
-- @excluded_ids は担当の非公開の確認用ID台帳から ARRAY<STRING> で渡す。
-- @recovered_at / @until は TIMESTAMP。試用環境と確認用・このMacを混ぜない。
WITH dedup AS (
  SELECT * EXCEPT(n) FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY received_at) AS n
    FROM `gnosis-echo-prod.telemetry.events`
    WHERE received_at >= @recovered_at AND received_at < @until
  ) WHERE n = 1
)
SELECT name, surface, COUNT(*) AS events, COUNT(DISTINCT install_id) AS installs
FROM dedup
WHERE install_id NOT IN UNNEST(@excluded_ids)
GROUP BY name, surface
ORDER BY name, surface
