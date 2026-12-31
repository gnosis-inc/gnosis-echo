---
title: Share tests with your team
navTitle: Share with your team
section: guide
order: 16
description: Manage test definitions in Git and share them with your team
keywords: share, team, Git, GitHub, version control, folder, YAML
related: data-location, accounts, cli
---

The test target's settings and test definitions are saved as files (the CLI calls this folder a "project"). If you create `echo-test/` in the target service's repository and manage it with Git, your team can review and share changes to tests.

## Shared files

| File / folder | Contents |
| --- | --- |
| `project.yaml` | Test target settings such as the target URL, account names, and references |
| `model/` | The map (the target's pages and the moves between them). Exploration and the AI add to it, and test operations live here |
| `tests/` | Tests that chain operations and checks |
| `files/` | Files uploaded by tests |

`_local/` holds things for this PC only, such as screenshots and local notes, and is not committed to git. `cases/` (the operation tree) from older versions can be moved into the map from the app or with `gnosis-echo model import`.

Run results, recordings, screenshots, and traces are not saved in the test target's folder. They are saved in the app settings area on each PC. Login states and secrets are also saved on each PC, so they are not included when you share the test target. For details, see [Data storage location](/en/help/data-location/).

## Open a test target in a repository

Choose **+** in the strip at the left edge of the screen, then **Import from Repository**, and pick the target service's repository (from your GitHub or GitLab list, a URL, or a folder on this computer). If the repository already has `echo-test/`, it opens. If not, it is created and you start by entering the target URL. If multiple test targets are found in a monorepo, choose the one you want.

You can also link a repository later to a test target you started with only a URL. Open the test target's **⋯** menu (or right-click it), choose **Link a Repository…**, and pick the repository. You can do the same from **Settings…** with **Link…** next to **Repository** under **Target Service**. If it already has an `echo-test/`, the test target in it opens (choose one if there are several), and your original test target stays in the list. If not, `echo-test/` is created and your current tests move into it; logins, conversations, and run records continue as they were. Nothing is committed, so create a PR from the Git panel to share the tests.

A test target that is already in a repository can be moved to a different repository from the same menu with **Change Repository…**. The tests are copied into the new repository's `echo-test/`, and the files in the previous repository are left as they are. You can't pick the repository it is already in.

Login states on each PC are not shared. Each team member logs in to the accounts they need on their own PC. → [Setting up multiple accounts](/en/help/accounts/)
