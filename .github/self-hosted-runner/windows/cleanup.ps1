# ジョブが終わるたびにランナーが流す（.env の ACTIONS_RUNNER_HOOK_JOB_COMPLETED、#1221）。
# 前のジョブのチェックアウト・node_modules・使い捨ての HOME・一時ファイルを次のジョブに残さない。
# ツールのキャッシュ（_tool の Node・Go）・アクションの置き場（_actions）・ランナーが使う _ で始まるフォルダは残す（毎回取り直すと遅い）。
$ErrorActionPreference = 'Continue'
$work = Join-Path (Split-Path -Parent $PSScriptRoot) '_work'
# 前のジョブが残したプロセス（例: テストが立てた中継 packages\net\bin\win-x64\echo-net.exe）が作業フォルダのファイルを掴んだままだと、
# 消せずに残り、次のジョブの取り出し（actions/checkout）が毎回落ちる。消す前に、消すフォルダの中の実行ファイルで動いているものを止める。
# _tool の Node などで、消すフォルダの中のスクリプトを動かしているもの（コマンドラインにフォルダが出る）も止める。
# _ で始まるフォルダ（_tool の Node など）の中だけで動いているものには触らない（ci.yml も checkout の前に同じことをする）
$dirs = Get-ChildItem -LiteralPath $work -Directory -Force -ErrorAction SilentlyContinue |
  Where-Object { -not $_.Name.StartsWith('_') } |
  ForEach-Object { $_.FullName.TrimEnd('\') + '\' }
if ($dirs) {
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
      $p = $_.ExecutablePath; $c = $_.CommandLine
      $_.ProcessId -ne $PID -and ($dirs | Where-Object {
        ($p -and $p.StartsWith($_, [System.StringComparison]::OrdinalIgnoreCase)) -or
        ($c -and $c.IndexOf($_, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) })
    } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
}
Get-ChildItem -LiteralPath $work -Directory -Force -ErrorAction SilentlyContinue |
  Where-Object { -not $_.Name.StartsWith('_') } |
  ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
if ($env:TEMP -and (Test-Path $env:TEMP)) {
  Get-ChildItem -LiteralPath $env:TEMP -Force -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue }
}
exit 0
