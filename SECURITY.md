# セキュリティ / Security

gnosis-echo は他人のページを開き、ログインやテスト用の秘密を扱います。脆弱性を見つけたら、**公開の Issue やプルリクエストには書かず**、次の窓口へ非公開で知らせてください。

gnosis-echo opens third-party pages and handles logins and test secrets. If you find a vulnerability, **please do not open a public issue or pull request**. Report it privately:

- GitHub の [Private vulnerability reporting](https://github.com/gnosis-inc/gnosis-echo/security/advisories/new)（Security タブの「Report a vulnerability」）
- メール / Email: echo-security@gnosis-tech.net

書いてほしいこと / Please include:

- 影響を受ける版と OS / affected version and OS
- 再現の手順（できれば最小の例）/ steps to reproduce (a minimal case if possible)
- 想定される影響（何が漏れる・何をさせられるか）/ the impact you expect

受け取ったら数営業日以内に返事をし、直す見込みと公開の時期を相談します。直すまでは内容を公にしないでください。
We aim to acknowledge reports within a few business days and will coordinate a fix and disclosure timeline with you.

## 対象 / Scope

- このリポジトリのデスクトップアプリ・ランナー・CLI・サイト / the desktop app, runner, CLI and site in this repository
- gnosis が運営するサーバー（gnosis-echo.com）/ the hosted server operated by gnosis

対象外 / Out of scope: 自分で建てたサーバーの設定の誤り、対象のサイトそのものの脆弱性 / misconfiguration of self-hosted servers, and vulnerabilities in the sites you test.
