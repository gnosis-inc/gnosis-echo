# GitHub OAuth の管理メモ / GitHub OAuth notes

「GitHub でログイン」（設定 → GitHub・GitLab、`gnosis-echo connect login github`）で使う OAuth アプリの管理メモです。
トークンを貼る代わりに、出たコードを GitHub の画面に入れて許可します（デバイスフロー）。

| 項目 | 値 |
|---|---|
| 種別 | OAuth App（GitHub App ではない。組織ごとのインストールが要らないため） |
| 名前 | `gnosis-echo Desktop`（許可の画面に出る。`gnosis-echo` は echo アカウントのサインイン用の別のアプリ） |
| 持ち主 | `gnosis-inc` |
| Client ID | `Ov23liVpeCCuW87Yzb7z` |
| Homepage / Callback URL | `https://gnosis-echo.com`（デバイスフローでは戻りを使わない） |
| Enable Device Flow | **オン**（オフだと `device_flow_disabled` で断られる） |
| Token expiration（Expire user access tokens） | **オフ**（登録の画面では最初からオン。オンだとトークンが 8 時間で切れ、echo は更新しないのでログインが外れる） |
| スコープ | `repo`（非公開のリポジトリを読み、Issue・PR を書く） |
| client secret | 作らない。デバイスフローでは要らない |

Client ID は `packages/core/src/github-oauth.ts` の `BUILT_IN_CLIENT_ID` に入れます（公開してよい値）。
空にすると「GitHub でログイン」を出しません。別のアプリで試すときは環境変数 `ECHO_GITHUB_CLIENT_ID` で渡せます。

- トークンは、貼り付けた Personal Access Token と同じ OS のキーチェーンの項目に入る。頭の `gho_` で見分ける
- ログアウトは手元から消すだけ。GitHub 側の取り消しの API には client secret が要るので、許可は人が GitHub の Settings → Applications で外す
- つなぐと「リポジトリから取り込む」に一覧が出る（最近更新した順、最大 1000 件）。つないでいなければ、その画面の中でログインできる
- 組織が OAuth アプリを制限していると、その組織の非公開リポジトリは管理者が許可するまで見えない
