#!/usr/bin/env bash
# Docker Desktop / Colima / WSL2 の Docker で 1 台だけ動かす。ホストのフォルダやソケットを渡さない。
set -euo pipefail
name="${1:-gnosis-linux}"
here="$(cd "$(dirname "$0")" && pwd)"
docker inspect "$name" >/dev/null 2>&1 && { echo "同じ名前のコンテナが既にあります: $name" >&2; exit 1; }
docker build -t gnosis-linux-runner "$here"
# Electron の sandbox が名前空間を作れるようにする Playwright 公式の profile（内容を blob ID で固定）。
# Docker の標準の syscall 制限に clone・setns・unshare の許可を足したもの。特権コンテナにはしない。
profile="$(mktemp)"
trap 'rm -f "$profile"' EXIT
gh api repos/microsoft/playwright/git/blobs/fddc05fb520affb145404e6f6f647ca96af8087d --jq .content |
  base64 --decode > "$profile"
docker run -d --name "$name" --hostname "$name" --restart unless-stopped \
  --init --cpus=2 --memory=4g --shm-size=1g --security-opt "seccomp=$profile" gnosis-linux-runner
# トークンは引数・Docker の環境設定・ファイルに置かず、登録プロセスの標準入力だけに渡す。
# 失敗したらコンテナは残るので、ログを確認してから削除し、やり直す。
gh api -X POST orgs/gnosis-inc/actions/runners/registration-token --jq .token |
  docker exec -i "$name" bash -c \
    'IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN; export ACTIONS_RUNNER_INPUT_TOKEN; exec ./config.sh "$@"' config \
    --unattended --url https://github.com/gnosis-inc --name "$name" --runnergroup gnosis-ci --labels gnosis --work _work
docker exec "$name" touch .configured
echo "登録しました。接続を確かめてください: docker logs $name"
