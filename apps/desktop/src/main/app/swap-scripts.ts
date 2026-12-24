/**
 * アプリを入れ替えるスクリプト（source-updater.ts の install が起動する）。electron に依存しないので
 * swap-scripts.test.ts が偽のフォルダで本当に動かして確かめる。
 *
 * どちらも引数は「アプリの PID / 今のアプリ / 新しいアプリ / 前の版の退避先 / ログ」。
 * アプリの終了を待ち（30 秒）、今の版を退避してから新しい版を置く。置けなかったら前の版に戻す。
 */

/** macOS。入れ替えたあと `open` で起動し直す。 */
export const SWAP_SCRIPT_SH = `
PID="$1"; APP="$2"; NEW="$3"; PREV="$4"; LOG="$5"
exec >>"$LOG" 2>&1
echo "[swap] $(date '+%Y-%m-%dT%H:%M:%S') $NEW -> $APP"
i=0
while kill -0 "$PID" 2>/dev/null; do
  i=$((i+1))
  if [ "$i" -gt 150 ]; then echo "[swap] app did not quit; nothing changed"; exit 1; fi
  sleep 0.2
done
rm -rf "$PREV"
mkdir -p "$(dirname "$PREV")"
if ! mv "$APP" "$PREV"; then
  echo "[swap] could not move the current app; nothing changed"
  open "$APP"
  exit 1
fi
if mv "$NEW" "$APP"; then
  echo "[swap] done (previous version kept at $PREV)"
else
  echo "[swap] could not place the new app; restoring the previous one"
  rm -rf "$APP"
  mv "$PREV" "$APP"
fi
open "$APP"
`;

/**
 * Windows の入れ替え（PowerShell）。引数は sh 版と同じ + 実行ファイル名。
 *
 * Windows で気をつけること（#751。アプリが閉じたまま戻ってこない・前の版のまま開き直す、の原因になる）:
 * - 本体（PID）が終わっても、同じフォルダから動く子（ランナー・同梱ブラウザ・クラッシュ収集）がしばらく残る。
 *   フォルダの中のファイルを誰かが開いている間は、フォルダごとの rename が通らない。終わるのを待つ（ランナーは親の stdin が閉じると
 *   終わり、ブラウザはランナーと一緒に終わる）。それでも残れば止めずに入れ替えをやめ、前の版を起動し直して、何が動いていたかを
 *   ログに書く。端末や時刻のきっかけから動いている CLI（resources\bin 経由。同じ exe を Node として使う）とそのブラウザも同じ扱い
 *   （保存の途中かもしれないものを強制終了しない。人のテストの実行を黙って落とさない）
 * - 終了直後はウイルス対策・索引がファイルを掴んでいることがある。移動は 1 秒おきに繰り返す（15 秒では足りないことがある）
 * - 別ドライブへの移動（アプリは D:、作業フォルダは C: など）は rename できずコピーになる。1GB 近いので、
 *   退避先が別ドライブなら、まず同じドライブの隣（<フォルダ>.previous）に rename で逃がし、新しい版を置いて
 *   起動し直してから、ゆっくり退避先へ運ぶ。運べなければ隣に残し、ログに書く
 * - source-updater.ts はこのスクリプトを作業フォルダを cwd にして起動する（アプリのフォルダを cwd にしていると、それ自体が
 *   フォルダを掴んで rename を妨げる）
 * - アプリの隣は利用者のフォルダ。消すのは自分が作った印（SWAP_MARKER）のあるフォルダ本体（リンクでないもの）だけで、
 *   同じ名前の別物があれば別の名前を使う
 */

/** 入れ替えが作ったフォルダ（<フォルダ>.new / <フォルダ>.previous）に置く印。これが無いフォルダは利用者のものとして触らない。 */
export const SWAP_MARKER = '.gnosis-echo-swap';

export const SWAP_SCRIPT_WINDOWS = `
param([int]$AppPid, [string]$App, [string]$New, [string]$Prev, [string]$Log, [string]$Exe)
function Log($m) { Add-Content -LiteralPath $Log -Value "[swap] $(Get-Date -Format s) $m" -Encoding UTF8 }
function SameDrive($a, $b) { [IO.Path]::GetPathRoot($a) -ieq [IO.Path]::GetPathRoot($b) }
function Running() {
  $prefix = $App.TrimEnd('\\') + '\\'
  @(Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)
  })
}
function Describe($procs) { ($procs | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }) -join ' ; ' }
function MoveDir($from, $to) {
  for ($n = 0; $n -lt 60; $n++) {
    try {
      if (SameDrive $from $to) {
        Move-Item -LiteralPath $from -Destination $to -ErrorAction Stop
      } else {
        if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Recurse -Force -ErrorAction Stop }
        Copy-Item -LiteralPath $from -Destination $to -Recurse -ErrorAction Stop
        Remove-Item -LiteralPath $from -Recurse -Force -ErrorAction Stop
      }
      return $true
    } catch {
      Log "retry ($n): $($_.Exception.Message)"
      Start-Sleep -Seconds 1
    }
  }
  return $false
}
function StartApp($dir) { Start-Process -FilePath (Join-Path $dir $Exe) -WorkingDirectory $dir }
Log "$New -> $App"
$i = 0
while (Get-Process -Id $AppPid -ErrorAction SilentlyContinue) {
  $i++
  if ($i -gt 300) { Log 'app did not quit; nothing changed'; exit 1 }
  Start-Sleep -Milliseconds 200
}
# Wait for whatever still runs from the app folder (runner, bundled browser, crash handler, a CLI run from a terminal).
# Nothing is killed: a process that is still saving would lose data, so give up and start the old version again instead.
$i = 0
while (($left = Running).Count -gt 0 -and $i -lt 60) {
  $i++
  Start-Sleep -Seconds 1
}
if ($left.Count -gt 0) {
  Log "not replacing: process(es) are still running from the app folder: $(Describe $left)"
  StartApp $App
  exit 1
}
if (Test-Path -LiteralPath $Prev) { Remove-Item -LiteralPath $Prev -Recurse -Force -ErrorAction SilentlyContinue }
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Prev) | Out-Null
$old = $Prev
if (-not (SameDrive $App $Prev)) {
  # The backup location is on another drive: rename the app to a sibling folder first. The sibling folder belongs to the
  # user, so only a leftover of a previous swap (marked) is removed; anything else with that name is left alone
  $old = "$App.previous"
  if (Test-Path -LiteralPath $old) {
    $item = Get-Item -LiteralPath $old -Force
    # only a real folder (not a link to somewhere else) with our marker is a leftover of a previous swap
    if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and (Test-Path -LiteralPath (Join-Path $old '${SWAP_MARKER}'))) {
      Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  if (Test-Path -LiteralPath $old) { $old = "$App.previous-$(Get-Date -Format yyyyMMddHHmmss)" }
}
if (-not (MoveDir $App $old)) {
  Log 'could not move the current app; nothing changed'
  StartApp $App
  exit 1
}
if ($old -ne $Prev) { New-Item -ItemType File -Force -Path (Join-Path $old '${SWAP_MARKER}') | Out-Null }
if (-not (MoveDir $New $App)) {
  Log 'could not place the new app; restoring the previous one'
  if (Test-Path -LiteralPath $App) { Remove-Item -LiteralPath $App -Recurse -Force -ErrorAction SilentlyContinue }
  MoveDir $old $App | Out-Null
  StartApp $App
  exit 1
}
StartApp $App
if ($old -ne $Prev) {
  if (-not (MoveDir $old $Prev)) { Log "done (previous version left at $old)"; exit 0 }
}
Log "done (previous version kept at $Prev)"
`;
