#!/bin/sh
# 毎日の版出し（release-cut.yml）と毎晩の開発版（dev-build.yml）を、オーナーの Mac の launchd から決まった時刻に起こす。
# GitHub の schedule は半日以上遅れて届くことがある（2026-12-15 は約 20 時間）ので、schedule は予備にして、こちらを主にする（docs/release.md）。
#
#   sh scripts/release-kick.sh install     ~/Library/LaunchAgents に 2 つ置いて読み込む（日本時間 3:07 開発版、13:07 版出し）
#   sh scripts/release-kick.sh uninstall   外す
#   sh scripts/release-kick.sh status      読み込まれているかと、最後のログ
#
# 起こすのは gh（この Mac の gh auth の人）。版出しは承認する人（CODEOWNERS の * の行）でないと resolve が止める。
# Mac が眠っていた時刻の分は起きたときに 1 回動く。電源が切れていた日は GitHub の schedule が拾う（同じ日の 2 回目は何もしない）。
# plist はこのチェックアウトに頼らない（gh を直接呼ぶ）ので、作業フォルダを消しても動き続ける。
set -eu

REPO="gnosis-inc/gnosis-echo"
AGENTS="$HOME/Library/LaunchAgents"
LOG="$HOME/Library/Logs/gnosis-echo-release-kick.log"
GH="$(command -v gh || echo /opt/homebrew/bin/gh)"

plist() { # <label> <hour> <minute> <gh の引数>
  label="$1" hour="$2" minute="$3"
  shift 3
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>echo "\$(date '+%F %T') ${label}"; "${GH}" workflow run $* --repo ${REPO}</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
</dict>
</plist>
EOF
}

# launchd の時刻はこの Mac の時刻（日本時間の前提）
JOBS="com.gnosis.echo-dev-build 3 7 dev-build.yml
com.gnosis.echo-release-cut 13 7 release-cut.yml -f kind=daily -f dry_run=false"

case "${1:-}" in
  install)
    mkdir -p "$AGENTS" "$(dirname "$LOG")"
    echo "$JOBS" | while read -r label hour minute args; do
      file="$AGENTS/${label}.plist"
      # shellcheck disable=SC2086
      plist "$label" "$hour" "$minute" $args > "$file"
      launchctl bootout "gui/$(id -u)" "$file" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$file"
      echo "置きました: ${file}（${hour}:$(printf '%02d' "$minute")）"
    done
    ;;
  uninstall)
    echo "$JOBS" | while read -r label _; do
      file="$AGENTS/${label}.plist"
      launchctl bootout "gui/$(id -u)" "$file" 2>/dev/null || true
      rm -f "$file"
      echo "外しました: $label"
    done
    ;;
  status)
    echo "$JOBS" | while read -r label _; do
      launchctl print "gui/$(id -u)/${label}" >/dev/null 2>&1 && echo "読み込み済み: $label" || echo "無し: $label"
    done
    [ -f "$LOG" ] && tail -n 6 "$LOG" || true
    ;;
  *)
    echo "使い方: sh scripts/release-kick.sh install | uninstall | status" >&2
    exit 2
    ;;
esac
