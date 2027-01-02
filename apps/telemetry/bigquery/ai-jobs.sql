-- AI の仕事: 週ごとの、頼んだ件数と終わり方。build = 作るテスト 1 件、fix = 直す 1 件。0.2.10 から付く。
-- made = できた、held = 確かめ切れず下書きのまま保留、error = 作れなかった、cancelled = 止めた、
-- started_minus_finished = その週の始まり − 終わり。終わりが届かない分（まだ動いている・開き直されていない）の目安。
-- 始まりと終わりを組にする番号は無いので、未完了の件数ではない。週をまたいだ仕事は、前の週に +1、次の週に -1 と出る（マイナスもある）。
-- 前の版の ai_generate（ok = 作り始めた）・ai_fix（error に止めた分が混ざる）とは意味が違うので、足さない
WITH jobs AS (
  SELECT
    event_id,
    ANY_VALUE(install_id) AS install_id,
    ANY_VALUE(name) AS name,
    ANY_VALUE(DATE_TRUNC(DATE(occurred_at, 'Asia/Tokyo'), WEEK(MONDAY))) AS week,
    ANY_VALUE(JSON_VALUE(props, '$.kind')) AS kind,
    ANY_VALUE(JSON_VALUE(props, '$.outcome')) AS outcome
  FROM `gnosis-echo-prod.telemetry.events`
  WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
    AND name IN ('ai_job_started', 'ai_job_finished')
  GROUP BY event_id
)
SELECT
  week,
  kind,
  COUNT(DISTINCT install_id) AS users,
  COUNTIF(name = 'ai_job_started') AS started,
  COUNTIF(outcome = 'ok') AS made,
  COUNTIF(outcome = 'held') AS held,
  COUNTIF(outcome = 'error') AS error,
  COUNTIF(outcome = 'cancelled') AS cancelled,
  COUNTIF(name = 'ai_job_started') - COUNTIF(name = 'ai_job_finished') AS started_minus_finished
FROM jobs
GROUP BY week, kind
ORDER BY week DESC, kind
