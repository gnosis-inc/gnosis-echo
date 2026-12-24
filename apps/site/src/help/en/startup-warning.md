---
title: A warning appears on launch
navTitle: Warning on launch
section: trouble
order: 20
description: What to do when you see "Windows protected your PC" or "the developer cannot be verified", and how to tell it is the real echo
keywords: warning, won't open, can't launch, developer, publisher, Gatekeeper, SmartScreen, protected, security, signature
related: install, updates, report
---

::: if windows-signed
Both the Mac and Windows versions are signed under the name of gnosis LLC. On either OS, don't open a copy you got from anywhere other than [gnosis-echo.com](/en/).
:::
::: if !windows-signed
The Mac version is signed under the name of gnosis LLC. **The Windows version is not signed yet** (signing starts with a release after Microsoft's review is complete). On either OS, don't open a copy you got from anywhere other than [gnosis-echo.com](/en/).
:::

::: os mac
The Mac version is also notarized by Apple. The first time you open it, macOS asks "“gnosis-echo” is an app downloaded from the internet. Are you sure you want to open it?" This is a normal confirmation that appears even for notarized apps. Press **Open**.

If you see "“gnosis-echo” cannot be opened because the developer cannot be verified" or "is damaged and can't be opened", the download was cut short or the copy came from somewhere else. Don't bypass it with "Open Anyway" in System Settings; download it again from [gnosis-echo.com](/en/) and reinstall.

To check the developer, run this in Terminal (replace `/Applications/gnosis-echo.app` with where you put it; dragging the app into the Terminal window inserts its path). It is echo if the output has a line `Authority=Developer ID Application: GNOSIS, LIMITED LIABILITY COMPANY`.

```
codesign -dv --verbose=2 /Applications/gnosis-echo.app
```
:::

::: os win
::: if windows-signed
The Windows version is signed as "GNOSIS, LIMITED LIABILITY COMPANY". When you open the installer (`gnosis-echo Setup <version>.exe`) and Windows asks "Do you want to allow this app to make changes to your device?", check that Verified publisher is **GNOSIS, LIMITED LIABILITY COMPANY** before you continue.

For a while after signing starts, SmartScreen may still show "Windows protected your PC". Press **More info**, and if Publisher is **GNOSIS, LIMITED LIABILITY COMPANY**, press **Run anyway**. If it shows any other name or "Unknown publisher", it is not echo. Don't open it; download it again from [gnosis-echo.com](/en/).
:::
::: if !windows-signed
The current Windows version is not signed, so when you open the installer (`gnosis-echo Setup <version>.exe`), SmartScreen shows "Windows protected your PC". If you downloaded it from [gnosis-echo.com](/en/), continue like this:

1. Press **More info**.
2. It shows App: `gnosis-echo Setup <version>.exe` and Publisher: **Unknown publisher**. For the current version, this is expected.
3. Press **Run anyway**. After installation, it launches without the warning.

The portable version (`gnosis-echo <version>.exe`) works the same way.
:::

`<version>` is the version number shown in the download section.

If you downloaded it with Microsoft Edge, it may stop with "isn't commonly downloaded". In the downloads list, press **…** next to the file → **Keep** → **Show more** → **Keep anyway**.

::: if !windows-signed
Updates after installation are installed by the app itself, so this warning doesn't appear for them. Once we release a signed version, Publisher will show "GNOSIS, LIMITED LIABILITY COMPANY". After that, if any other publisher name appears, it is not echo. Don't open it; download it again from [gnosis-echo.com](/en/).
:::
::: if windows-signed
Updates after installation are installed by the app itself, so this warning doesn't appear for them.
:::

If **Run anyway** doesn't appear on a company PC, your administrator blocks apps that aren't allowed yet. Contact your company's administrator.
:::
