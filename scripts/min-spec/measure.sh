#!/bin/bash
# 入れ物の中で node ユーザーとして動く。起動の測定（scripts/perf.mjs）と、echo-test/desktop のテストを 1 本ずつ流し、
# その間のメモリを 0.5 秒ごとに取る。結果は /out/log.txt
set -u
cd /repo
( while true; do
    ps -eo rss=,args= | awk -v t="$(date +%s.%N)" '{tot+=$1} /electron|chrom|headless_shell/ {app+=$1} END {printf "%s %d %d\n", t, tot/1024, app/1024}'
    sleep 0.5
  done ) > /out/mem.txt &
sampler=$!
echo "== 起動（scripts/perf.mjs）" > /out/log.txt
timeout 900 node scripts/perf.mjs --runs 3 >> /out/log.txt 2>&1
echo "perf exit $?" >> /out/log.txt
for t in $TESTS; do
  s=$(date +%s)
  timeout 900 node scripts/ci.mjs echo-test desktop --test "$t" --no-build > "/out/test-$t.txt" 2>&1
  echo "test $t exit $? $(( $(date +%s) - s ))s" >> /out/log.txt
done
kill $sampler
# 入れ物全体（cgroup）の一番多かったメモリ。ps の合計は共有のページを重ねて数えるので大きめに出る
awk '{if ($2 > m) m = $2; if ($3 > a) a = $3} END {print "ps の合計の最大 MB", m, "うちアプリとブラウザ MB", a}' /out/mem.txt >> /out/log.txt
awk '{print "入れ物全体の最大 MB", int($1 / 1048576)}' /sys/fs/cgroup/memory.peak >> /out/log.txt 2>/dev/null
