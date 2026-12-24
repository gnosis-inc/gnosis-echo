---
title: Test with multiple accounts
navTitle: Multiple accounts
section: guide
order: 13
description: Register a login state for each role and assign it to tests
keywords: account, permissions, admin, regular user, tenant, role
related: login, share
---

An account represents "who the test runs as." You register a display name, role, and so on, and the login state for each account is saved on this PC. Passwords are not saved.

## Register an account

Choose **Sign-in** in the bar under the browser to open the tools window and, under Accounts, choose **+ Add**. Enter a display name, set an ID and notes if needed, and save. Use a name that identifies the role or tenant, such as "Admin (tenant-a)".

You can save the login state from **Log In First…** in the account list. You can also log in for the first time when a test runs. For how to log in, see [Test services that require login](/en/help/login/).

## Assign accounts to tests

Tell the AI which account to use when it creates the test. Flows that use multiple accounts work too. Include who does what in your request, for example "Check, as a regular user, the information the admin shared."

The test target's settings store only the definitions, such as account names and roles. Login states are saved on each PC and are not shared when you share the test target.
