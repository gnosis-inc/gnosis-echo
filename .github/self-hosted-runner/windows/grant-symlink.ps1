# 専用のユーザー（gnosis-runner）に「シンボリック リンクの作成」の権利を渡す。管理者の PowerShell で流す。
#
#   powershell -ExecutionPolicy Bypass -File .\grant-symlink.ps1 [-User gnosis-runner]
#
# Windows は既定で管理者しかシンボリックリンクを作れない。CI のテストは「リンクを読まない」ことを確かめるために
# リンクを作るので、管理者でない専用のユーザーでは EPERM で落ちる（#1251 の CI）。権利はこの 1 つだけ渡し、管理者にはしない。
# setup.ps1 も中で呼ぶ。登録済みの PC にはこれだけ流す（サービスを再起動して、新しい権利をランナーに持たせる）。
param(
  [string]$User = 'gnosis-runner',
  [switch]$NoRestart
)
$ErrorActionPreference = 'Stop'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '管理者の PowerShell で流してください' }

$sid = (New-Object Security.Principal.NTAccount($User)).Translate([Security.Principal.SecurityIdentifier]).Value
$right = 'SeCreateSymbolicLinkPrivilege'
$tmp = Join-Path $env:TEMP "grant-symlink-$PID"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
try {
  $exported = Join-Path $tmp 'export.inf'
  secedit /export /cfg $exported /areas USER_RIGHTS | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "今の権利を読めませんでした（secedit /export $LASTEXITCODE）" }
  $line = Get-Content $exported | Where-Object { $_ -match "^$right\s*=" } | Select-Object -First 1
  $holders = if ($line) { @(($line -split '=', 2)[1].Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) } else { @() }
  if ($holders -contains "*$sid") {
    Write-Host "$User はもう $right を持っています"
  } else {
    # 今持っている人（既定は Administrators）を残したまま足す
    $holders += "*$sid"
    $inf = Join-Path $tmp 'grant.inf'
    Set-Content -Path $inf -Encoding Unicode -Value @(
      '[Unicode]', 'Unicode=yes',
      '[Version]', 'signature="$CHICAGO$"', 'Revision=1',
      '[Privilege Rights]', "$right = $($holders -join ',')"
    )
    secedit /configure /db (Join-Path $tmp 'grant.sdb') /cfg $inf /areas USER_RIGHTS | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "権利を渡せませんでした（secedit /configure $LASTEXITCODE）" }
    Write-Host "$User に $right を渡しました"
  }
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

# 権利はログオンのときに付くので、動いているランナーは再起動するまで持たない
if (-not $NoRestart) {
  foreach ($s in Get-Service -Name 'actions.runner.*' -ErrorAction SilentlyContinue) {
    Restart-Service -Name $s.Name -Force
    Write-Host "サービス $($s.Name) を再起動しました"
  }
}
