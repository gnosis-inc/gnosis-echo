#!/usr/bin/env bash
# 社内の Mac を gnosis-inc の組織ランナー（CI を回すマシン）にする（#1221）。管理者のユーザーで 1 回流す。
#
#   sudo ./setup.sh [--name <ランナー名>] [--group gnosis-ci]
#
# やること: 専用のユーザー gnosis-runner（管理者ではない）を作り、そのホームにランナーを置いて組織に登録し、
# そのユーザーの LaunchAgent（svc.sh install）として常駐させる。画面を使うテストのために、gnosis-runner は
# ログインしたままにしておく（ユーザーの切り替えで裏に置く）。ジョブが終わるたびに作業フォルダを消す（hooks/cleanup.sh）。
# 登録トークンとパスワードはその場で聞く（sysadminctl も）。画面・ファイル・コマンドの引数に残さない。手順の全体は ../README.md。
set -euo pipefail

NAME="$(scutil --get LocalHostName | tr '[:upper:]' '[:lower:]')-mac"
GROUP=gnosis-ci
RUNNER_USER=gnosis-runner
ORG_URL=https://github.com/gnosis-inc
VERSION=2.338.2
# https://github.com/actions/runner/releases/tag/v2.338.2 の SHA-256
SHA_ARM64=25a065af409ffa317ab4d5a3b614dd15fc9c40f2172bc1b35a1b1258e919a388
SHA_X64=109fff505a34014a7e8d1acb850c33d404811102f572b8fb9788e2fff013cc49

while [ $# -gt 0 ]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --group) GROUP="$2"; shift 2 ;;
    *) echo "知らない引数: $1" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" = 0 ] || { echo 'sudo で流してください' >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="/Users/$RUNNER_USER"
DIR="$HOME_DIR/actions-runner"
[ -f "$DIR/.runner" ] && { echo "$DIR はもう登録済みです。登録し直すなら README の「外す」を先に" >&2; exit 1; }

# 1. 専用のユーザーから読めてしまうホームを、登録の前に知らせる（macOS は既定でグループ staff・全員がホームの中を見られる）。
# CI では依存のインストールなど PR のコードが動くので、普段のプロジェクト（.env・鍵）のあるホームは先に閉じておく
for h in /Users/*; do
  u="$(basename "$h")"
  case "$u" in Shared|Guest|"$RUNNER_USER") continue ;; esac
  [ -d "$h" ] || continue
  mode="$(stat -f '%Lp' "$h")"
  if [ $((8#$mode & 8#077)) -ne 0 ]; then
    echo "注意: $h（$mode）は $RUNNER_USER から中を見られます。閉じるなら: sudo chmod 700 '$h'"
    READABLE=1
  fi
done
if [ -n "${READABLE:-}" ]; then
  read -rp '閉じなくてよいホームだけですか（y で続ける）: ' OK
  [ "$OK" = y ] || { echo '閉じてから流し直してください' >&2; exit 1; }
fi


# 2. CI の手が使う道具。git（Xcode の Command Line Tools）と GitHub CLI（main-red の Issue を読む）。Node・Go は CI が自分で入れる
xcode-select -p >/dev/null 2>&1 || { echo 'Command Line Tools がありません。xcode-select --install のあとで流し直してください' >&2; exit 1; }
TOOL_PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
PATH="$TOOL_PATH" command -v gh >/dev/null || { echo 'gh がありません。普段のユーザーで brew install gh のあとで流し直してください' >&2; exit 1; }

# 3. 専用のユーザー（標準ユーザー）。ログインに使うパスワードはここで決める
if ! id "$RUNNER_USER" >/dev/null 2>&1; then
  echo "$RUNNER_USER のパスワードを決めます（裏でログインしておくのに使う。- を渡すと sysadminctl がその場で聞く）"
  sysadminctl -addUser "$RUNNER_USER" -fullName 'GitHub Actions runner (gnosis-inc)' -password - -home "$HOME_DIR"
  createhomedir -c -u "$RUNNER_USER" >/dev/null
fi
chmod 700 "$HOME_DIR"

# 4. ランナー本体を取って確かめ、置く
if [ "$(uname -m)" = arm64 ]; then ARCH=arm64; SHA=$SHA_ARM64; else ARCH=x64; SHA=$SHA_X64; fi
TGZ="$(mktemp -d)/runner.tar.gz"
curl -fsSL -o "$TGZ" "https://github.com/actions/runner/releases/download/v$VERSION/actions-runner-osx-$ARCH-$VERSION.tar.gz"
echo "$SHA  $TGZ" | shasum -a 256 -c - >/dev/null || { echo 'ランナーの tar.gz の SHA-256 が合いません' >&2; exit 1; }
# 取ったファイルは root だけが読める一時フォルダにあるので、root で展開してから専用のユーザーに渡す
mkdir -p "$DIR/hooks"
tar -xzf "$TGZ" -C "$DIR"
rm -rf "$(dirname "$TGZ")"
chown -R "$RUNNER_USER" "$DIR"
install -o "$RUNNER_USER" -m 700 "$HERE/cleanup.sh" "$DIR/hooks/cleanup.sh"

# 5. 登録する。トークンはどのコマンドの引数にも載せず（ほかの人がプロセスの一覧・sudo の記録で見られないように）、
# 標準入力で専用のユーザーの側へ渡して環境変数にする（printf は bash の組み込みなので引数にならない）
read -rsp '登録トークン（組織の Settings → Actions → Runners → New runner に出るもの）: ' TOKEN; echo
cd "$DIR"
printf '%s\n' "$TOKEN" | sudo -H -u "$RUNNER_USER" bash -c \
  'IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN; export ACTIONS_RUNNER_INPUT_TOKEN; exec ./config.sh "$@"' config \
  --unattended --url "$ORG_URL" --name "$NAME" --runnergroup "$GROUP" --labels gnosis --work _work
unset TOKEN
echo "ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$DIR/hooks/cleanup.sh" | sudo -u "$RUNNER_USER" tee -a "$DIR/.env" >/dev/null
# LaunchAgent の PATH は /usr/bin:/bin だけなので、gh（Homebrew）の入った PATH を渡す（runsvc.sh が .path を読む）
echo "$TOOL_PATH" | sudo -u "$RUNNER_USER" tee "$DIR/.path" >/dev/null

# 6. gnosis-runner の LaunchAgent にする。gnosis-runner がログインしている間だけ動く（画面を使うテストが動くように）。
# 起動はそのユーザーのログインで（ほかのユーザーの画面の中で launchctl から起こすと、別のセッションで動いてしまう）
sudo -u "$RUNNER_USER" env HOME="$HOME_DIR" ./svc.sh install
echo "次に: ユーザーの切り替えで $RUNNER_USER に 1 回ログインし（ランナーが起きる）、普段のユーザーに戻してください（ログアウトはしない）"

echo "登録しました: $NAME（グループ $GROUP、ラベル self-hosted / macOS / gnosis）"
