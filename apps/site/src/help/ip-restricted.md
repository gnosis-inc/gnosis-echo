---
title: IP 制限のあるテスト先を試す
navTitle: IP 制限のあるテスト先
section: guide
order: 17
description: VPN や会社のプロキシの先にしか無いテスト先を、手元の PC の echo から試す
keywords: IP 制限, IP アドレス制限, VPN, WireGuard, 踏み台, SSH, SOCKS, IAP, プロキシ, PAC, 社内, 検証環境, 許可された回線, HTTPS_PROXY, proxy-server, 届かない
related: login, cli, data-location
---

決まった回線・VPN・プロキシからしか開けないテスト先も、手元の PC の echo から試せます。echo は PC の VPN とプロキシの設定をそのまま使うので、**ふだんのブラウザでテスト先を開けるなら、echo からも届きます**。開けないときは、先に PC を相手の VPN や許可された回線につないでください。

## echo が使う道

| つなぎ方 | ブラウザのタブ | アプリでのテストの実行 | CLI の `run` |
| --- | --- | --- | --- |
| OS の VPN | 使う | 使う | 使う |
| OS のプロキシ設定（PAC を含む） | 使う | 使う | 使う |
| 環境変数 `HTTPS_PROXY`・`HTTP_PROXY` | 使わない | 使わない | 使わない |
| 起動の引数 `--proxy-server` | 使う | 使う | 関係しない |

- プロキシは、OS の設定（mac は「システム設定」→「ネットワーク」→ 使っている回線 →「詳細」→「プロキシ」）に入れてください。ターミナルの環境変数だけに入れたプロキシは、echo は使いません。
- 名前がプロキシの先でしか引けないテスト先では、テストが始まるまで少し待つことがあります（テスト先が起きているかの確かめが、プロキシを通らないため）。テストそのものはプロキシを通って届きます。

上の表は mac で確かめた結果です。Windows・Linux と、Firefox・WebKit での実行は、まだ確かめていません。

## echo の中だけで VPN につなぐ（WireGuard）

PC 全体を VPN につながずに、テスト先だけを相手の VPN に通せます。相手（お客さん）から WireGuard の設定ファイル（`.conf`）をもらい、echo に取り込みます。echo の中だけで VPN を張り、OS の VPN には触らないので、ほかのアプリにも管理者の権限にも影響しません。

1. 設定ファイルを名前を付けて取り込む: `gnosis-echo net add customer-vpn --file ./wg0.conf`
2. テスト先の `project.yaml` に `net: customer-vpn` の 1 行を書く
3. つながるか確かめる: `gnosis-echo net check`（名前を省くと `project.yaml` の `net`）

- 書いたテスト先は、ブラウザのタブ・アプリでのテストの実行・CLI の `run` が、全部その接続を通ります。
- 取り込んだ中身は、この PC の echo に暗号化して置きます。`project.yaml` に書くのは名前だけなので、鍵は共有の git に入りません。同じテスト先を使うチームの人は、それぞれ自分の設定ファイルを同じ名前で取り込みます。
- 設定ファイルは人（PC）ごとに 1 つずつもらってください。同じ設定ファイルを 2 台で使うと、相手の VPN がどちらに返すか定まらず、両方が切れたりつながったりします。
- VPN に流すのは、設定ファイルの `AllowedIPs` の宛先だけです。ほかの宛先はふつうの道を通ります。名前は設定ファイルの `DNS` で引きます。
- 取り込んでいない・相手が答えないときは、テストを始めずに理由を言って止まります（テストの失敗にはしません）。
- 一覧は `gnosis-echo net list`、外すのは `gnosis-echo net rm customer-vpn` です。

## 踏み台を通す（コマンドで開く中継）

テスト先が「決まった IP からしか開けない」とき、その IP を持つ踏み台（SSH で入れるサーバー）を通して、テスト先だけをそこから出せます。echo が指定のコマンド（`ssh -D` など）を起動し、それが開く SOCKS5 を通します。WireGuard と同じく、OS のプロキシや VPN には触りません。

1. 設定を JSON で書く（例: `bastion.json`）

   ```json
   {
     "kind": "command",
     "command": ["/bin/zsh", "-lc", "exec gcloud compute ssh my-bastion --zone=asia-northeast1-b --project=my-project --tunnel-through-iap --quiet -- -N -D 127.0.0.1:{port} -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=2"],
     "direct": ["identitytoolkit.googleapis.com", "securetoken.googleapis.com"],
     "readyTimeoutSeconds": 60
   }
   ```

2. 取り込む: `gnosis-echo net add bastion --file ./bastion.json`（設定の「VPN」の画面でも取り込めます）
3. テスト先の `project.yaml` に `net: bastion` の 1 行を書き、`gnosis-echo net check` で確かめる

- `command` はコマンドと引数の並びです。シェルは通さないので、`gcloud` のように PATH やログインの設定が要るものは、上の例のように `/bin/zsh -lc` を自分で書きます。`ssh -N -D 127.0.0.1:{port} 踏み台` のように直接書くこともできます。
- `{port}` は echo が選んだ空きポートに置き換わります。コマンドはそのポートの 127.0.0.1 に SOCKS5 を開いてください。
- 名前は踏み台の側で引きます。踏み台が切れたら、テスト先への通信はエラーになります。PC から直接つなぐことには切り替えません（次に使うときに 1 回だけコマンドを起動し直します）。
- `direct` のホストだけは、HTTPS（443 番）のときに PC から直接つなぎます（ホスト名の完全一致）。踏み台の側で断られる、ログインの API などに使います。IP は書けません。
- `169.254.169.254`（メタデータ）・`10.x`・`192.168.x`・`100.64.x` などの内部の IP と、`localhost` のような点の無い名前・`*.internal`・`*.local` へは、踏み台を通しません。名前が踏み台の側で内部の IP になるものまでは止められないので、踏み台は検証用のものを使ってください。
- コマンドが `readyTimeoutSeconds` 秒（既定 60 秒）たっても SOCKS を開かないか、先に終わったときは、コマンドのエラーの最後の数行を付けて止まります。ログインのやり直しなどの途中経過をコマンドが標準エラーに出したときは、その秒数を過ぎても、最後の出力から 90 秒（全体で最長 3 分）は待ちます。
- `command` は、echo がこの PC でそのまま実行します。人から受け取った設定は、中身を読んでから取り込んでください。
- 取り込んだ中身は暗号化して置きます。一覧・画面・記録に出すのは、コマンドの名前（例: `zsh → gcloud`）と `direct` だけです（つながらなかったときは、コマンドのエラーの最後の数行も出ます）。
- 通信が無いまま 15 分たつか、接続を外すと、コマンドも止めます。

## 届かないとき

- ふだんのブラウザで開けるか、もう一度確かめてください。VPN をつなぎ直したあとは、echo のタブを再読み込みします。
- 会社のプロキシを、echo のためだけに別に通したい場合は、[不具合を報告する・質問する](/help/report/)から知らせてください。
- 人が見ていない間（PC を閉じた後）に回すことは、今はできません。
