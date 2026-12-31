---
title: Register design docs and source code as AI references
navTitle: Register references
section: guide
order: 14
description: Register the target service's source code and documents as the test target's references
keywords: references, reference, design document, specification, source code, GitHub, GitLab, Notion, Google Drive
related: ai-fix, cli
---

When you register references, the AI can search and read the target service's source code and documents when it creates or fixes tests. Only the locations you register are used.

## Add a reference

Open **Settings → References** and choose a type from **+ Add…**.

| Type | How it is read |
| --- | --- |
| Local folder | Reads a folder on this PC |
| Git repository | Shallow clones and reads from GitHub, GitLab, or an internal Git server |
| Notion | After connecting, fetches and reads the specified pages |
| Google Drive | After connecting, fetches and reads the specified folders and files |
| Other web page | Registers a link to open in the browser. The page body is not loaded as a reference |

If the test target is inside the target service's Git repository, that repository is added as a reference automatically.

Connect Notion and Google Drive first in **Settings → Notion & Google Drive**. For private GitHub / GitLab repositories, the SSH keys and Git credentials on this PC can be used. If there are none, connect in **Settings → GitHub & GitLab** (GitHub: Sign in with GitHub, `gh auth login` or a personal access token; GitLab: `glab auth login` or a personal access token; self-managed GitLab: `glab`). Notion, Google Drive, and Git tokens are stored in the OS keychain, not in the test target's files.

## What is read

- For local folders, the contents of the specified folder are read. `.git`, `node_modules`, and files starting with `.env` are not read.
- Git, Notion, and Google Drive references can be searched and read after they are fetched. Web page references are links only.
- To have the AI read a public web page just once, attach the URL in the chat and choose **Load as Material**. For attaching URLs, see [Create and fix tests with AI](/en/help/ai-fix/).

In the CLI, you can check references with `gnosis-echo ref list`, `ref search`, and `ref show`. → [Use from the CLI and LLMs](/en/help/cli/)
