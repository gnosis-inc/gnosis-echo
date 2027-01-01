---
title: Where data is stored and what is sent out
navTitle: Data storage location
section: trouble
order: 22
description: Where tests, recordings, and login states are stored. What echo sends out
keywords: storage, location, folder, data, privacy, telemetry, sending, delete, disk space, recording
related: share, login, report
---

## Storage locations

| Item | Location |
| --- | --- |
| Test definitions (test target) | `echo-test/` in the repository when imported from a repository. Test targets made with **+ New Test Target** are in the app's settings folder |
| Recordings, screenshots, traces, run logs | The app's settings folder (this PC only; not in the test target's folder) |
| Login states, passkeys, secrets | The app's settings folder (this PC only; not in the test target's folder) |
| Crash logs | The app's settings folder. Open it with **Help → Open Crash Logs Folder** |

Set up a test target with **+** in the strip at the left edge of the screen, by entering a URL or with **Import from Repository**.

## Recording size

Recordings, screenshots, and traces take tens of MB per run. echo keeps a storage limit per test target (200MB by default), and after each run it automatically deletes the oldest runs that go over the limit. The most recent run is never deleted. The tests themselves (definitions) are not touched.

You can change the limit in **Settings → Storage**. Setting it to 0 disables deletion. The same screen shows how much space is in use, and **Clean Up Now** reduces it to the limit. Even when recordings are deleted, the record of "when, who, and what happened" remains.

Earlier versions kept recordings in the test target's `runs/`. When you open such a test target, they are moved automatically and `runs/` is removed.

## What is sent out

- Usage data and diagnostic information do not include test definitions, recordings, screenshots, target service URLs, or account information.
- Anonymous usage data (days used, features used and how they were started, rough ranges of counts and durations, success or failure, version, OS) is sent to the gnosis-echo server only if you opt in on the first-launch screen or under **Settings → Privacy**. **Nothing is sent by default.** Data is deleted within 13 months of receipt. You can stop anytime, but data already sent cannot be deleted individually.
- Crash logs stay on this PC. Only if you choose **Send crash summaries** on the first-launch screen or under **Settings → Privacy**, summaries of crashes that happen after that (type, error name, where in echo it happened, version, OS) are sent and published as **public Issues** on gnosis-echo's GitHub. **Nothing is sent by default.** Error text, pages under test, and the fact that a tab under test crashed are not sent. To report one yourself, [export it and attach it](/en/help/report/).
- When you use AI features, your request, attached materials, and the screen information the request needs are sent to the provider of your default AI connection (Anthropic, OpenAI, Azure OpenAI, Amazon Bedrock, Vertex AI, the provider of an OpenAI-compatible API, or your ChatGPT plan).
- To check for updates, echo asks the distribution server whether a new version is available. → [Updates](/en/help/updates/)
- Downloads of echo and its updates are counted per day and per file. These counts do not include IP addresses or anything that identifies a device. The counting happens on the download server, so it cannot be turned off in settings.
