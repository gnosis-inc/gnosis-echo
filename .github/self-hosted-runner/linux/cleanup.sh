#!/usr/bin/env bash
# このコンテナ専用の作業フォルダだけを消す。Node・Go とアクションのキャッシュは残す。
set -euo pipefail
work="$(cd "$(dirname "$0")/.." && pwd)/_work"
for d in "$work"/*/; do
  [ -d "$d" ] || continue
  case "$(basename "$d")" in _tool|_actions) continue ;; esac
  rm -rf -- "$d"
done
