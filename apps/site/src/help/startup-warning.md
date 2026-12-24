---
title: 起動すると警告が出る
navTitle: 起動すると警告が出る
section: trouble
order: 20
description: 「PC が保護されました」「開発元を確認できない」と出たときの進み方と、本物の echo かの確かめ方
keywords: 警告, 開けない, 起動できない, 開発元, 発行元, Gatekeeper, SmartScreen, 保護, セキュリティ, 署名
related: install, updates, report
---

::: if windows-signed
mac 版も Windows 版も、合同会社gnosis の名前で署名して配っています。どちらも [gnosis-echo.com](/) 以外から手に入れたものは開かないでください。
:::
::: if !windows-signed
mac 版は合同会社gnosis の名前で署名して配っています。**Windows 版はまだ署名していません**（署名は、Microsoft の審査が通ったあとの版から付けます）。どちらも [gnosis-echo.com](/) 以外から手に入れたものは開かないでください。
:::

::: os mac
mac 版は Apple の公証も済ませています。初めて開くときの「“gnosis-echo” はインターネットからダウンロードされたアプリケーションです。開いてもよろしいですか？」は、公証済みのアプリにも必ず出る正常な確認です。「開く」を押してください。

「“gnosis-echo” は開発元を確認できないため開けません」「壊れているため開けません」と出たときは、ダウンロードが途中で切れたか、配布元が違うものです。システム設定の「このまま開く」で回避せず、[gnosis-echo.com](/) からもう一度ダウンロードして入れ直してください。

開発元を確かめるには、ターミナルで次を実行します（`/Applications/gnosis-echo.app` は入れた場所に合わせます。アプリをターミナルの窓にドラッグするとそのパスが入ります）。`Authority=Developer ID Application: GNOSIS, LIMITED LIABILITY COMPANY` の行があれば echo です。

```
codesign -dv --verbose=2 /Applications/gnosis-echo.app
```
:::

::: os win
::: if windows-signed
Windows 版は「GNOSIS, LIMITED LIABILITY COMPANY」の名前で署名しています。インストーラ（`gnosis-echo Setup <版>.exe`）を開いて「このアプリがデバイスに変更を加えることを許可しますか？」などが出たときは、「確認済みの発行元」が **「GNOSIS, LIMITED LIABILITY COMPANY」** であることを確かめてから進めてください。

署名を付けて間もない間は、SmartScreen が「Windows によって PC が保護されました」と出すことがあります。**「詳細情報」** を押し、「発行元」が **「GNOSIS, LIMITED LIABILITY COMPANY」** なら **「実行」** で進めます。ほかの名前や「不明な発行元」と出たときは echo ではありません。開かずに [gnosis-echo.com](/) から入れ直してください。
:::
::: if !windows-signed
今の Windows 版は署名していないので、インストーラ（`gnosis-echo Setup <版>.exe`）を開くと SmartScreen が「Windows によって PC が保護されました」と出します。[gnosis-echo.com](/) から落としたものなら、次の手順で進めます。

1. **「詳細情報」** を押します。
2. 「アプリ」が `gnosis-echo Setup <版>.exe`、「発行元」が **「不明な発行元」** と出ます。今の版ではこれで正しい表示です。
3. **「実行」** を押します。インストールのあとは、警告なしに起動します。

ポータブル版（`gnosis-echo <版>.exe`）も同じ手順です。
:::

`<版>` はダウンロード欄に出ている版の数字です。

Microsoft Edge でダウンロードしたとき、「一般的にダウンロードされていません」と止まることがあります。ダウンロードの一覧でそのファイルの **「…」** → **「保持」** → **「詳細表示」** → **「保持する」** と進めてください。

::: if !windows-signed
インストールのあとの更新は、アプリが自動で入れるので、この警告は出ません。署名を付けた版を出したら、「発行元」に「GNOSIS, LIMITED LIABILITY COMPANY」と出るようになります。そのあとに「GNOSIS, LIMITED LIABILITY COMPANY」以外の発行元の名前が出たら、echo ではありません。開かずに [gnosis-echo.com](/) から入れ直してください。
:::
::: if windows-signed
インストールのあとの更新は、アプリが自動で入れるので、この警告は出ません。
:::

会社の PC で「実行」が出ないときは、管理者が許可していないアプリを止めています。社内の管理者に相談してください。
:::
