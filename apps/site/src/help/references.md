---
title: 設計書やソースを AI の参照に登録する
navTitle: 参照資料を登録する
section: guide
order: 14
description: 対象サービスのソースコードや資料をテスト先の参照に登録する
keywords: 参照, リファレンス, 設計書, 仕様書, ソースコード, GitHub, GitLab, Notion, Google Drive
related: ai-fix, cli
---

参照を登録すると、AI がテストを作成・修正するときに、対象サービスのソースコードや資料を検索・閲覧できます。登録した場所だけが対象です。

## 参照を追加する

**「設定 → 参照」** を開き、**「＋ 追加…」** から種類を選びます。

| 種類 | 読み込み方 |
| --- | --- |
| ローカルフォルダ | この PC 上のフォルダを読みます |
| Git リポジトリ | GitHub、GitLab、社内 Git から shallow clone して読みます |
| Notion | 接続後、指定したページを取得して読みます |
| Google Drive | 接続後、指定したフォルダやファイルを取得して読みます |
| その他の Web ページ | ブラウザで開くためのリンクを登録します。参照からページ本文は読み込みません |

テスト先が対象サービスの Git リポジトリ内にある場合、そのリポジトリは自動で参照に追加されます。

Notion と Google Drive は **「設定 → Notion・Google Drive」** で先に接続します。GitHub / GitLab の非公開リポジトリは、この PC の SSH 鍵や Git 認証を使えます。無ければ **「設定 → GitHub・GitLab」** でつなぎます（GitHub は「GitHub でログイン」・`gh auth login`・Personal Access Token、GitLab は `glab auth login`・Personal Access Token。自前の GitLab は `glab`）。Notion・Google Drive・Git のトークンは OS のキーチェーンに保存され、テスト先のファイルには入りません。

## 読み込み範囲

- ローカルフォルダは指定したフォルダ内が対象です。`.git`、`node_modules`、`.env` で始まるファイルは読みません。
- Git・Notion・Google Drive の参照は取得後に検索・閲覧できます。Web ページ参照はリンクのみです。
- 公開 Web ページを一度だけ AI に読ませる場合は、会話に URL を添付し **「資料として読み込む」** を選びます。URL の添付については[AI でテストを作る・直す](/help/ai-fix/)を参照してください。

CLI では `gnosis-echo ref list`、`ref search`、`ref show` で参照を確認できます。→ [CLI・LLM から使う](/help/cli/)
