# gnosis-echo test project

This folder is a gnosis-echo project (where project.yaml lives). Before reading, writing or running tests,
first run the following and read the commands, the test format (JSON Schema) and the notes.

    gnosis-echo agent-context

- If `gnosis-echo` is not found, ask for it to be installed from the app's Settings → Command Line.
  Even before that, on macOS you can call `/Applications/gnosis-echo.app/Contents/Resources/bin/gnosis-echo` directly
- Do not write files by hand; write them with `gnosis-echo test add` (it validates and returns what to fix)
- cases/ is the old format. Do not write new ones
- Keep tests where they show up in the echo app's left list (under echo-test/ in the target service's repository).
  Test targets and results (recordings, screenshots) you run with `gnosis-echo run` appear in the app's list and run history, marked "Command Line"
