---
title: Create tests by recording
navTitle: Create by recording
section: guide
order: 10
description: Have AI turn what you did in the browser into a test
keywords: record, recording, action, check, section, make test, history
related: first-test, ai-fix, results
---

Everything you do in echo's browser is kept in a history in the background, whether or not you pressed a button. There is no separate recording screen. **Create by Recording** only adds a section mark to the history, so actions you did earlier can become tests too. When you're done, you have AI turn that part of the history into a test. When the chat AI or the CLI drives the same tab, those steps appear in the history alongside yours. The pages and steps you touch are also added to the map (`model/`) in the background, so the map grows even if you don't make a test.

## Operate the browser

In the **Tests** tab of the right panel, choose **+ Create Test → ⏺ Create by Recording**. echo's browser opens and a section mark is added to the history. If the login state hasn't been saved, you are asked to log in first.

Then go through the flow you want to check as you normally would.

## Make it a test

The bar under the browser frame shows the name of the current section and its number of steps. Choose **Make Test** and a request is placed in a new chat (or in the current one while the AI is thinking). Review it and send it; the AI reads the actions from the history and creates a test, including checks. If there is something specific you want to check, add it to the request.

If no AI is connected, the connection settings open. The history is kept, so once you save a connection you return to the chat and can continue.

## Separate your actions

Before starting actions that should become a different test, choose **Section** in the bar under the browser frame, enter a name, and press Enter.

## Fix a test

Tell the AI what to change in the chat. If a run fails, you can also [have AI suggest a fix](/en/help/ai-fix/) from the result screen.
