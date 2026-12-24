-- 届いたか: 1 台ぶんの行を新しい順に。install_id は配布版の userData/settings.json の telemetry.installId
--   bq --project_id=gnosis-echo-prod --location=asia-northeast1 query --use_legacy_sql=false \
--     --parameter=install_id:STRING:<installId> < apps/telemetry/bigquery/arrived.sql
SELECT received_at, occurred_at, name, props, app_version, platform, arch, surface
FROM `gnosis-echo-prod.telemetry.events`
WHERE received_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 7 DAY)
  AND install_id = @install_id
ORDER BY received_at DESC
LIMIT 100
