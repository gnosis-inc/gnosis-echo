#!/bin/bash
# 最低動作スペックを測る（#1276）。CPU とメモリを絞った Linux の入れ物（Docker）で、本物のアプリを起動し、
# echo-test/desktop のテストを流して、通るか・どれだけかかるか・メモリをどれだけ使うかを見る。
#
#   scripts/min-spec/run.sh [<CPU 数> <メモリ> ...]   例: scripts/min-spec/run.sh 2 2g 1 1500m
#
# 組を省くと、下の既定の組を順に測る。結果は scripts/min-spec/out/c<CPU>-m<メモリ>/log.txt（git には入れない）。
# 前提: Docker（mac なら colima など。VM に 4 CPU・6GB 以上）。今のコミット（git archive HEAD）を測る。
# 入れ物の中の sandbox は名前空間を作るので --cap-add SYS_ADMIN と seccomp=unconfined が要る（測るためだけ）
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
tests=${MIN_SPEC_TESTS:-"run-result tab-page map-edit settings"}
if [ $# -eq 0 ]; then set -- 4 4g 2 4g 1 4g 0.5 4g 2 2g 2 1500m 2 1250m 2 1g; fi

ctx=$(mktemp -d)
trap 'rm -rf "$ctx"' EXIT
mkdir "$ctx/repo"
git -C "$root" archive HEAD | tar -x -C "$ctx/repo"
cp "$here/Dockerfile" "$here/measure.sh" "$ctx/"
docker build -t gnosis-echo-min-spec "$ctx"

while [ $# -ge 2 ]; do
  cpus=$1 mem=$2; shift 2
  label="c${cpus}-m${mem}" name="gnosis-echo-min-spec-$$"
  echo "▶ CPU ${cpus}・メモリ ${mem}"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker create --name "$name" --cpus="$cpus" --memory="$mem" --memory-swap="$mem" --shm-size=512m \
    --cap-add SYS_ADMIN --security-opt seccomp=unconfined -e TESTS="$tests" \
    gnosis-echo-min-spec runuser -u node -- env HOME=/home/node bash /measure.sh >/dev/null
  docker start -a "$name" >/dev/null 2>&1 || true
  rm -rf "${here:?}/out/$label" && mkdir -p "$here/out/$label"
  docker cp "$name:/out/." "$here/out/$label/" >/dev/null
  docker rm "$name" >/dev/null
  grep -E '  [0-9]+/[0-9]+:|exit|MB' "$here/out/$label/log.txt" | sed 's/^/  /'
done
