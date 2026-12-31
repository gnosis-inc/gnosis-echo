---
title: Run tests and view results
navTitle: Run and view results
section: start
order: 3
description: What you see during a run, and how to view recordings, screenshots, and traces
keywords: run, result, recording, video, screenshot, trace, failure, success, history, notification, devices, mobile, network speed, clock
related: waiting, ai-fix, data-location
---

## Run

- Run all tests: <kbd>⇧⌘⏎</kbd> (on Windows, <kbd>Shift+Ctrl+Enter</kbd>), or **Run All** in the <kbd>⌘K</kbd> palette
- Run the selected test: <kbd>⌘⏎</kbd> (on Windows, <kbd>Ctrl+Enter</kbd>)
- Stop a run: <kbd>⌘.</kbd>. The list shows **Stopped**.

By default, multiple tests run **3 at a time in parallel**. You can change the number of concurrent runs to 1–8 in **Settings → Run**. Tests that must run alone, such as those that change shared state, run one at a time so they don't overlap with other tests.

## Run by tag

You can give tests **tags** such as `smoke` or `nightly` to group them (the ones you always run, the ones you run now and then). Each row in the list shows its tags, and choosing a tag above the list narrows it to tests with that tag. Choose several tags to keep only the tests that have all of them.

While a tag filter is on, **"▶ tag name: N"** appears above the list; choose it to run only the tests with that tag. N is the number of tests that can run; tests with issues are not included.

To add or remove tags, choose a row in the list and use the tag row at the top of the details that open. Remove a tag with **×**; type a name in the field and press Enter to add one. Existing tags are suggested as you type. Tags use letters, digits, `-` and `_` only, and uppercase letters are lowercased. Tags are written to the test file (`tags` in `tests/<id>.yaml`), so they are shared through Git like any other change.

## During a run

Each row in the list shows **Running / Needs Action / Queued / Passed / Failed / Stopped / Not Run**. A small window in the corner of the screen shows the running browser, and you can enlarge it with ⤢. When multiple tests run in parallel, the small window shows one of them.

When a person's input is needed, such as a two-step verification code, the test stops with **Needs Action**. → [Stopped at "Needs Action"](/en/help/waiting/)

When you're not looking at the app, OS notifications appear when a test needs action and when **Run All** finishes. You can turn notifications and their sound on or off with **Notify When Action Is Needed** and **Notify When Finished** under **Settings → General**.

## Try other devices and conditions

To test on a phone or tablet screen, first add the device under **Devices** in **Settings → Test Target Settings → Target Service**. Adding a device does not add runs to your existing tests. Then open a test in the test list and check the device under **Run on**. The test runs once per checked device and appears in the run list as "test@device". A test with no devices checked runs only on the first device (usually PC). Tests used to run on every device of the test target, so check the phone again under **Run on** for tests you still want to run there (its earlier phone results then show in the list again).

Use **Network Speed** in the bar under the browser frame to simulate a slow connection. To simulate location, time zone, language or time, use `gnosis-echo browser conditions` in the CLI.

## Run at set times

In **Settings → Auto-Check**, add a scheduled run and choose a repeat pattern (daily, weekdays, selected days of the week, every few hours) and a time to run all tests, selected tests, or tests with a tag.

- When you choose a tag, the matching tests are listed; only the checked ones run. Tests that start matching later (pulled in, or re-tagged) are **held** and do not run until you press "Include" on the row.
- If no test matches the tag, the run does not start and the row shows the reason in red.

- It only runs while the test target is open in echo. Runs that came due while echo was closed or the PC was asleep run once the next time you open it. echo never wakes the PC.
- While a run is in progress, the PC won't go to sleep from being idle (closing the lid or sleeping it manually still works). While a run is stopped waiting for a person, this hold is released.
- If another run is in progress, it runs after that one finishes.
- Since no one is assumed to be present, it doesn't ask you to log in. Tests for accounts without a saved login state are skipped, and tests whose login has expired fail. A test that stops at a manual step (needs action) fails instead of waiting.
- Each scheduled run row shows what actually happened on its last run. For example, "The 3:00 run, at 9:10" means it ran late (after sleep, for instance), "Once at 9:10 for the 3 runs since 3:00" means the backlog was run once, "No runnable tests" is why it could not start, and next to that are the passed and failed counts.
- The settings apply to this PC only. Runs appear as **Scheduled Run** in the run history.
- To run at set times while the PC is closed, wait for server-side runs (coming later).

## Let AI check your changes

Under **Check Changes with AI** in **Settings → Auto-Check**, choose when an AI check starts on its own. Both are off at first.

- **When a PR / MR Is Merged**: checks each PR / MR merged into the branch shown on the right.
- **When You Commit Locally**: checks each commit you make on this PC.

Checks start in the background and the results appear under **Changes** in the left panel. When both are off, a row is only added there.

## View results

Click a row in the list to open its details on the right, where the steps and the list of **Checks** are laid out like a storyboard, with screenshots from the latest run.

On the result screen, you can play the recording and click a step to jump to the screen at that moment. Past results for that test are listed at the top, newest first; click one to switch to that run. **Open Trace** opens Playwright's Trace Viewer, where you can follow network traffic and even the elements that were clicked in detail.

You can also [have AI diagnose or fix](/en/help/ai-fix/) a failed test right there.
