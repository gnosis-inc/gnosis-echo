-- テストの実行: 週ごと・始め方ごとの、始まった回数と終わり方。
-- by のある記録（0.2.10 から）だけを数える。前の版は、断られた実行でも始まりが付き、裏の実行・再開では付かない。
-- started_minus_finished = その週の始まり − 終わり。終わりが届かない回（実行の途中でアプリが終わった・まだ実行中・送れなかった）の目安。
-- 始まりと終わりを組にする番号は無いので、未完了の件数ではない。週をまたいだ回は、前の週に +1、次の週に -1 と出る（マイナスもある）
WITH runs AS (
  SELECT
    event_id,
    ANY_VALUE(install_id) AS install_id,
    ANY_VALUE(name) AS name,
    ANY_VALUE(DATE_TRUNC(DATE(occurred_at, 'Asia/Tokyo'), WEEK(MONDAY))) AS week,
    ANY_VALUE(JSON_VALUE(props, '$.by')) AS started_by,
    ANY_VALUE(JSON_VALUE(props, '$.result')) AS result
  FROM `gnosis-echo-prod.telemetry.events`
  WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 90 DAY)
    AND name IN ('run_started', 'run_finished')
    AND JSON_VALUE(props, '$.by') IS NOT NULL
  GROUP BY event_id
)
SELECT
  week,
  started_by,
  COUNT(DISTINCT install_id) AS users,
  COUNTIF(name = 'run_started') AS started,
  COUNTIF(result = 'passed') AS passed,
  COUNTIF(result = 'failed') AS failed,
  COUNTIF(result = 'cancelled') AS cancelled,
  COUNTIF(result = 'error') AS error,
  COUNTIF(name = 'run_started') - COUNTIF(name = 'run_finished') AS started_minus_finished
FROM runs
GROUP BY week, started_by
ORDER BY week DESC, started DESC
