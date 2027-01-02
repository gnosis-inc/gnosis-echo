---
title: Install echo
navTitle: Install
section: start
order: 1
description: How to install on Mac / Windows, and system requirements
keywords: install, download, system requirements, dmg, exe, setup
related: startup-warning, first-test, updates
---

echo is a desktop app (the app, command and downloads are named gnosis-echo; this site calls it echo). The browser used to run tests (Chromium) and the components for recording are included in the app, so **you don't need to install Node or Playwright separately**. Even in environments with restricted outbound access, such as corporate networks, nothing else is downloaded after installation.

## System requirements

| OS | Supported | File |
| --- | --- | --- |
| macOS | macOS 13 (Ventura) or later, Apple Silicon (M1 or later) | `.dmg` (recommended) / `.zip` |
| Windows | Windows 10 / 11 (x64) | Installer `.exe` (recommended) / portable `.exe` |

Intel Macs and Linux are not supported (on Linux CI you can use just the CLI without the app; see "Use in CI (Linux)" in [Use from the CLI and LLMs](/en/help/cli/)). echo tests web apps that open in the bundled Chromium. The app and the CLI are available in Japanese and English, chosen from the OS language (change it under **Settings → General → Display Language**).

## Hardware requirements

| | Minimum | Recommended |
| --- | --- | --- |
| Memory | 8 GB | 16 GB or more |
| CPU | 2 cores | 4 cores or more |
| Free disk space | 2 GB | 10 GB or more (SSD) |

echo uses about 0.5 GB of memory right after it starts, and about 1.2–1.4 GB while a test is running (including the browser used for testing). These were measured on a light page; heavy web apps and more browser tabs use more. Together with the OS and your other apps, a PC with 4 GB of memory is not enough. On a slow CPU echo still works, but starting up and running tests take several times longer. Recordings and other results are added to your disk each time you run tests.

## How to install

::: os mac
1. Download the `.dmg` from [Download](/en/).
2. In the window that opens, drag the echo icon to the Applications folder.
3. Open echo from Applications. If a warning appears, see [A warning appears on launch and the app won't open](/en/help/startup-warning/).
:::

::: os win
1. Download the installer (the `.exe` with `Setup` in its name) from [Download](/en/).
2. When run, it installs into your user folder (`%LOCALAPPDATA%\Programs`). **No administrator rights are required.**
3. Open echo from the Start menu. If a warning appears, see [A warning appears on launch and the app won't open](/en/help/startup-warning/).

On PCs where you can't install apps, you can run the portable `.exe` directly. However, the portable version can't update itself from within the app.
:::

## First launch

First, review the terms and a few other items. You can also connect GitHub and GitLab on the same screen (optional; if you are already signed in with `gh` or `glab`, just choose "Use gh login" or "Use glab login"). When you start, the "gnosis-echo" test target and a practice page open, and a tutorial starts. You can skip it. Continue with [Create your first test](/en/help/first-test/).
