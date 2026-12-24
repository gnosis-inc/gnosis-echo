-- 続けて使っているか: 初めて起動した週ごとに、その n 週後にもう一度起動した台数と割合。
-- 表は 365 日で消え、ここでは 180 日しか見ないので、それより前から使っている台は「初めて」が後ろにずれる
WITH opened AS (
  SELECT install_id, DATE_TRUNC(DATE(occurred_at), WEEK(MONDAY)) AS week
  FROM `gnosis-echo-prod.telemetry.events`
  WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 180 DAY)
    AND name = 'app_opened'
  GROUP BY install_id, week
),
first_seen AS (
  SELECT install_id, MIN(week) AS cohort FROM opened GROUP BY install_id
),
cohort_size AS (
  SELECT cohort, COUNT(*) AS installs FROM first_seen GROUP BY cohort
)
SELECT
  f.cohort,
  DATE_DIFF(o.week, f.cohort, WEEK) AS weeks_later,
  COUNT(DISTINCT o.install_id) AS users,
  ROUND(COUNT(DISTINCT o.install_id) / ANY_VALUE(c.installs), 2) AS ratio
FROM first_seen f
JOIN opened o USING (install_id)
JOIN cohort_size c USING (cohort)
GROUP BY f.cohort, weeks_later
ORDER BY f.cohort, weeks_later
