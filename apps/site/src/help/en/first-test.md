---
title: Create your first test
navTitle: Create your first test
section: start
order: 2
description: Set up the target service and create a test from your browser actions or a chat with AI
keywords: create, record, new, project, getting started, guide
related: results, login, record
---

In echo, you set up a "test target" for each service you test. If you already have a test target open, skip to "Create a test."

## Create a test target

Choose **+** (Add Test Target) in the strip at the left edge of the screen and enter the URL of the service to test. The URL of the page you were viewing in the browser is filled in for you. The test target is created inside the app's data.

The test target's name, URL, references, login info, secrets and automatic checks can be changed under **Test Target Settings** (**Target Service**, **References**, **Logins, Secrets & Inboxes**, **Auto-Check**) in the settings, opened with the **gear** to the right of the test target's name in the left panel, **Settings…** in the test target's right-click menu, or <kbd>⌘,</kbd> (on Windows, <kbd>Ctrl+,</kbd>).

To keep tests in the target service's repository, choose **Import from Repository** on the same screen. If you are connected to GitHub or GitLab, you can pick from your repositories; if not, you can connect right on that screen. You can also paste a URL, or choose a folder with **From a Folder on This Computer…**. echo looks for `echo-test/` in the repository and creates it if there is none. If a screen appears asking you to choose a target in a monorepo, choose the app you want to test.

## Create a test

Both ways use AI, so first register a connection in **Settings → AI Connections** and set it as **Default**. Then, from **+ Create Test** in the **Tests** tab of the right panel, choose **⏺ Create by Recording** or **✨ Create with AI**.

- **Create by Recording** — Operate echo's browser and have AI turn your actions into a test. For the steps, see [Create tests by recording](/en/help/record/).
- **Create with AI** — Describe what you want to check. When the AI proposes check items, select the ones to create and choose **Start Creating N Items** (N is the number of selected items). The AI may ask about anything unclear. For details, see [Create and fix tests with AI](/en/help/ai-fix/).

## Run

Press <kbd>⇧⌘⏎</kbd> (on Windows, <kbd>Shift+Ctrl+Enter</kbd>), or choose **Run All** in the palette opened with <kbd>⌘K</kbd> (on Windows, <kbd>Ctrl+K</kbd>), to run all runnable tests. To run just one, choose **Run** on its row in the **Tests** tab. For how to check results, see [Run tests and view results](/en/help/results/).
