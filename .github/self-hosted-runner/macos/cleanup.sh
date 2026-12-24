#!/usr/bin/env bash
# ジョブが終わるたびにランナーが流す（.env の ACTIONS_RUNNER_HOOK_JOB_COMPLETED、#1221）。
# 前のジョブのチェックアウト・node_modules・使い捨ての HOME・一時ファイルを次のジョブに残さない。
# ツールのキャッシュ（_tool の Node・Go）・アクションの置き場（_actions）・ランナーが使う _ で始まるフォルダは残す（毎回取り直すと遅い）。
work="$(cd "$(dirname "$0")/.." && pwd)/_work"
for d in "$work"/*/; do
  case "$(basename "$d")" in _*) continue ;; esac
  rm -rf "$d"
done
tmp="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)"
[ -n "$tmp" ] && [ -d "$tmp" ] && find "$tmp" -mindepth 1 -maxdepth 1 -exec rm -rf {} + 2>/dev/null
exit 0
