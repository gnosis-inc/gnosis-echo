---
title: Create and fix tests with AI
navTitle: Create and fix with AI
section: guide
order: 11
description: Ask in plain words to create tests, or have AI fix failed tests
keywords: AI, generate, fix, repair, API key, connection, Claude, OpenAI, Azure, Bedrock, AWS, Vertex AI, Gemini, GPT, compatible, Chat Completions, Sarashina, auto-fix, failure, attachment, materials, specification, Excel, PDF, image, URL, Notion, Google Drive, spreadsheet
related: references, record, results
---

Before using AI, register a connection in **Settings → AI Connections** and set it as **Default**. Claude (Anthropic), OpenAI, Azure OpenAI, Amazon Bedrock, Vertex AI and OpenAI-compatible (Chat Completions) APIs are supported, as well as a ChatGPT plan (use your Plus / Pro allowance via Sign in with ChatGPT; no API key needed). You can check the settings with **Try It** on the connection screen. OpenAI and Azure OpenAI require a model that supports the Responses API and structured output. For OpenAI-compatible APIs, enter the URL up to `…/v1` as the endpoint. The model must support structured output (json_schema) and tool calling; for APIs that don't accept images or PDFs, those are left out when sending.

Amazon Bedrock supports Claude. Enter the region (e.g. `ap-northeast-1`), the model ID (e.g. `jp.anthropic.claude-opus-5-5`) and a Bedrock API key. Vertex AI supports Claude and Gemini. Enter the project ID and region (e.g. `my-project/global`), the model name and the credentials JSON (a service account key, or the contents of the file created by `gcloud auth application-default login`). Both connect through your computer's proxy settings, so keys limited to your company network work too. For a connection that CI also uses, enter the key of a dedicated service account that can only call Vertex AI (a personal login JSON also carries your permissions beyond AI).

## Have AI create tests

In the **Tests** tab of the right panel, choose **+ Create Test → ✨ Create with AI** and describe what you want to check. The AI breaks it down into check items and presents candidates as cards. Select the items to create and choose **Start Creating N Items**; the AI then operates the target screens and builds the tests. If anything is unclear, it shows a question.

To continue from an existing operation, choose **✨ Branch with AI** in that row's details. The AI can search and read the target service's source code and design documents you registered in [References](/en/help/references/).

### Chats are split by topic

If you haven't touched a chat for an hour or more, the next one starts fresh. To pick up where you left off, choose **Continue previous chat**. A chat stays open if you haven't answered the AI's question, checks are still being built, or you have an unsent message.

To start another topic right away, choose **+** at the top right of the chat.

### Attach materials

If you attach specifications, checklists, screenshots, and so on to your request, the AI reads them before creating tests. You can point to the material in your request, for example "Turn the 'Admin' items in the attached test sheet into tests."

You can attach files (PDF, images, Word, Excel, PowerPoint, text) or a URL from your browser by dropping them onto the chat. If a dialog is open, drop them onto the dialog to add them.

Pressing **+** to the left of the input field offers three more ways to attach.

| Method | What it does |
| --- | --- |
| **File** | Choose a file on this PC. You can also add one by pasting (a screenshot) into the request field |
| **URL** | Enter a URL for Notion, Google Docs / Sheets / Slides, or a public web page, then **Load** |
| **Google Drive** | Browse your Drive in echo and choose |

If you write a URL in your request, choose **🔗 Load as Material** when it appears to attach it. Just writing the URL does not load its content.

**Supported formats**

- Files: PDF, images, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), text files (.txt / .md / .csv / .json, etc.; Shift_JIS is also supported)
- For Word, Excel, and PowerPoint, **only the text inside** is read. If the figures or images matter, attach the material as a PDF. Old formats (.xls / .doc / .ppt) cannot be read
- Notion: the page body and the tables of databases inside it. The content of child pages is not included (attach the URL of each child page you want read separately)
- Google: Docs are read as text, Sheets as all sheets, and Slides as a PDF
- Web pages: the body of pages that open without login. Pages that need JavaScript to render or require login cannot be read, so attach them as a PDF

**Notion and Google Drive need a connection first**

Register them in **Settings → Notion & Google Drive**. Only what is shared with the connection can be read.

- Notion: save an integration token, then add that integration to the pages you want read via "…" → "Connections"
- Google Drive: connect your own account with **Sign in with Google**. To read shared drives and the like through a service account instead, open **service account**, save its JSON key, and share the folders or files you want read with that account's address

Up to 10 items per request. If something is too large, echo tells you right away instead of reading only part of it. Narrow it down to the part you need and attach it again.

Attached materials are sent to the AI (the provider of the default connection) for that one request only. They are not saved in the test target's folder. Register materials you always want the AI to read in [References](/en/help/references/).

## Have AI fix tests

On the result screen of a failed test, press **✨ Fix Test with AI**. Under **What to fix (optional)** you can add a note such as "It's clicking before the result appears. Add a wait.", then press **Propose a Fix**.

The AI reads the run log (timing of each step), the error, and the screen at the point of failure, and returns a revised version of that test's steps. **Compare before and after**, then choose **Apply and Rerun** or **Apply Only**.

To first tell a test problem from a product bug, use **Diagnose Failure with AI** on the result screen. The AI reports the kind of failure (test problem / product bug / environment problem / login screen) with its reasoning, and if it has a fix you can take it in with **Approve and Apply to Transition Map**.
