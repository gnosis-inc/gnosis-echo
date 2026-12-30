@echo off
REM gnosis-echo CLI launcher (bundled with the app, Windows).
REM Runs resources\runner\cli.cjs with the app executable as Node (ELECTRON_RUN_AS_NODE=1),
REM the same approach as VS Code code.cmd. Keep this file ASCII-only: cmd reads it in the OEM code page.
REM Note: cmd re-parses the argument list, so arguments containing newlines cannot be passed.
REM Pass steps with --steps-file or --steps-stdin instead.
setlocal
set "RESOURCES=%~dp0.."
set "ELECTRON=%~dp0..\..\gnosis-echo.exe"
if not exist "%ELECTRON%" goto :no_app
set NODE_OPTIONS=
set NODE_REPL_EXTERNAL_MODULE=
if not defined PLAYWRIGHT_BROWSERS_PATH set "PLAYWRIGHT_BROWSERS_PATH=%RESOURCES%\ms-playwright"
set "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
set "GNOSIS_ECHO_BUNDLED=1"
set "GNOSIS_ECHO_EDITION=release"
if exist "%RESOURCES%\edition-dev" set "GNOSIS_ECHO_EDITION=dev"
set "ELECTRON_RUN_AS_NODE=1"
"%ELECTRON%" "%RESOURCES%\runner\cli.cjs" %*
exit /b %ERRORLEVEL%

:no_app
echo gnosis-echo: app executable not found: "%ELECTRON%" 1>&2
exit /b 2
