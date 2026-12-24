# 社内の Windows を gnosis-inc の組織ランナー（CI を回すマシン）にする（#1221）。管理者の PowerShell で 1 回流す。
#
#   powershell -ExecutionPolicy Bypass -File .\setup.ps1 [-Name <ランナー名>] [-Group gnosis-ci]
#
# やること: 専用のユーザー gnosis-runner（管理者ではない）を作り、C:\actions-runner にランナーを置いて組織に登録し、
# そのユーザーのサービスとして常駐させる。ジョブが終わるたびに作業フォルダを消す（hooks\cleanup.ps1）。
# 登録トークンはその場で聞く。画面・ファイル・コマンドの引数に残さない（環境変数でランナーに渡す）。
# 手順の全体は ..\README.md。
param(
  [string]$Name = "$($env:COMPUTERNAME.ToLower())-win",
  [string]$Group = 'gnosis-ci',
  [string]$Dir = 'C:\actions-runner',
  [string]$User = 'gnosis-runner'
)
$ErrorActionPreference = 'Stop'

$Version = '2.338.2'
# https://github.com/actions/runner/releases/tag/v2.338.2 の SHA-256
$Sha256 = @{
  'X64'   = 'a1f17aa987fc8158bc7521d284912267a0d01b7c2c4684b33c86783b5e8221cc'
  'Arm64' = '0790e3f586c2c5388ed8e293e7cef01bd0e8a2c5c68dd0a628f848b61da4b3a7'
}
$OrgUrl = 'https://github.com/gnosis-inc'

$me = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw '管理者の PowerShell で流してください' }
if (Test-Path (Join-Path $Dir '.runner')) { throw "$Dir はもう登録済みです。登録し直すなら README の「外す」を先に" }

# 1. 専用のユーザーから読めてしまう場所を、登録の前に知らせる。C: 以外のドライブの直下は、既定で Authenticated Users・Users が読める。
# CI では依存のインストールなど PR のコードが動くので、普段のプロジェクト（.env・鍵）は先に閉じておく
$wide = @('S-1-5-11', 'S-1-5-32-545', 'S-1-1-0')
foreach ($d in Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Root -ne "$env:SystemDrive\" -and (Test-Path $_.Root) }) {
  $open = (Get-Acl $d.Root).Access | Where-Object {
    $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -and
    $(try { $wide -contains $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $false })
  }
  if ($open) {
    Write-Warning "$($d.Root) は全員が読めます。プロジェクト（.env・鍵）を置いているフォルダは、README の手順（icacls）で閉じてください"
    $readable = $true
  }
}
if ($readable -and (Read-Host 'プロジェクトのフォルダを閉じましたか（y で続ける）') -ne 'y') { throw '閉じてから流し直してください' }


# 2. CI の手が使う道具。Git（shell: bash は Git の bash）と GitHub CLI（main-red の Issue を読む）。Node・Go は CI が自分で入れる
function Install-Tool($cmd, $id) {
  if (Get-Command $cmd -ErrorAction SilentlyContinue) { return }
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { throw "$cmd がありません。$id を入れてから流し直してください" }
  Write-Host "$id を入れます"
  winget install --id $id -e --scope machine --accept-source-agreements --accept-package-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine')
}
Install-Tool git Git.Git
Install-Tool gh GitHub.cli
$gitBin = Join-Path (Split-Path -Parent (Split-Path -Parent (Get-Command git).Source)) 'bin'
if (-not (Test-Path (Join-Path $gitBin 'bash.exe'))) { throw "Git の bash が見つかりません（$gitBin）" }
# node_modules の深いパスで落ちないように
Set-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -Value 1 -Type DWord

# 3. 専用のユーザー。パスワードは使い捨ての乱数（サービスの登録にだけ使い、どこにも残さない）
$bytes = New-Object byte[] 24
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$password = [Convert]::ToBase64String($bytes) + 'a1!'
$secure = ConvertTo-SecureString $password -AsPlainText -Force
if (Get-LocalUser -Name $User -ErrorAction SilentlyContinue) {
  Set-LocalUser -Name $User -Password $secure
} else {
  New-LocalUser -Name $User -Password $secure -PasswordNeverExpires -UserMayNotChangePassword -Description 'GitHub Actions runner (gnosis-inc)' | Out-Null
  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $User # Users（管理者には入れない）
}
# テストはリンクを作って「読まない」ことを確かめるので、リンクを作る権利だけ渡す（Windows の既定は管理者だけ）
& (Join-Path $PSScriptRoot 'grant-symlink.ps1') -User $User -NoRestart

# 4. ランナー本体を取って確かめ、置く
$arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'Arm64' } else { 'X64' }
$zip = Join-Path $env:TEMP "actions-runner-$Version.zip"
Invoke-WebRequest -Uri "https://github.com/actions/runner/releases/download/v$Version/actions-runner-win-$($arch.ToLower())-$Version.zip" -OutFile $zip
if ((Get-FileHash $zip -Algorithm SHA256).Hash.ToLower() -ne $Sha256[$arch]) { Remove-Item $zip; throw 'ランナーの zip の SHA-256 が合いません' }
New-Item -ItemType Directory -Force -Path $Dir | Out-Null
Expand-Archive -Path $zip -DestinationPath $Dir -Force
Remove-Item $zip
# 管理者・SYSTEM・専用のユーザーだけが触れる（ほかのユーザーからは見えない）
icacls $Dir /inheritance:r /grant:r '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' "${User}:(OI)(CI)M" | Out-Null

# 5. ジョブが終わるたびの後片付けと、ジョブの環境。ランナーは起動のたびに .env を自分の環境に読み込み、ジョブもそれを受け継ぐ
#   （.path は Linux・mac の runsvc.sh だけが読み、Windows のサービスでは効かない。#1221 の最初の登録で落ちた）
#   PATH: Git の bash を System32 より先に。System32 の bash.exe は WSL で、shell: bash がそれを選ぶと npm ci から落ちる
#   PSExecutionPolicyPreference: Windows の既定（Restricted）だと後片付けの .ps1 が止められる。ランナーとその子プロセスだけ RemoteSigned にする
New-Item -ItemType Directory -Force -Path (Join-Path $Dir 'hooks') | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'cleanup.ps1') (Join-Path $Dir 'hooks\cleanup.ps1') -Force
Add-Content -Path (Join-Path $Dir '.env') -Value @(
  "ACTIONS_RUNNER_HOOK_JOB_COMPLETED=$Dir\hooks\cleanup.ps1",
  'PSExecutionPolicyPreference=RemoteSigned',
  "PATH=$gitBin;" + [Environment]::GetEnvironmentVariable('Path', 'Machine')
)

# 6. 登録してサービスにする。トークンとパスワードは引数でなく環境変数で渡す（ほかの人がプロセスの一覧で見られないように）
$tokenSecure = Read-Host '登録トークン（組織の Settings → Actions → Runners → New runner に出るもの）' -AsSecureString
$env:ACTIONS_RUNNER_INPUT_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($tokenSecure))
$env:ACTIONS_RUNNER_INPUT_WINDOWSLOGONPASSWORD = $password
try {
  Push-Location $Dir
  .\config.cmd --unattended --url $OrgUrl --name $Name --runnergroup $Group --labels gnosis --work _work `
    --runasservice --windowslogonaccount ".\$User"
  if ($LASTEXITCODE -ne 0) { throw "登録に失敗しました（$LASTEXITCODE）" }
} finally {
  Pop-Location
  Remove-Item Env:ACTIONS_RUNNER_INPUT_TOKEN, Env:ACTIONS_RUNNER_INPUT_WINDOWSLOGONPASSWORD -ErrorAction SilentlyContinue
  $password = $null
}

Write-Host "登録しました: $Name（グループ $Group、ラベル self-hosted / Windows / gnosis）。サービス actions.runner.* が $User で動いています"
