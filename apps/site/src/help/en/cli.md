---
title: Use from the CLI and LLMs
navTitle: Use from the CLI and LLMs
section: guide
order: 15
description: Create, run, and check tests from the terminal. The entry point for having LLMs write tests
keywords: CLI, command, terminal, shell, LLM, agent, Claude, agent-context, JSON, CI, Linux, GitHub Actions, Clerk, login, environment variables
related: share, references, shortcuts
---

You can create, run, and check the same tests as in the app from the terminal. It is also the entry point for having an LLM (AI agent) write and run tests.

## Install

The CLI is bundled with the app. Press **Settings → Command Line → Install Command Line Tool**, then run the following in a newly opened terminal.

```bash
gnosis-echo --help
```

::: os mac
A link is created at `/usr/local/bin/gnosis-echo` (you may be asked for an administrator password).
:::

::: os win
It is added to your user PATH and can be used from newly opened terminals. Not available in the portable version.
:::

## Use in CI (Linux)

On Linux (x64) CI such as GitHub Actions `ubuntu-latest`, you can download just the CLI without installing the app. You don't need to build echo from source. All you need is Node.js 22.13 or later.

```yaml
jobs:
  e2e:
    runs-on: ubuntu-latest
    env:
      # The version to use. curl -sI https://gnosis-echo.com/dl/latest/cli-linux-x64 shows the current one
      GNOSIS_ECHO_VERSION: <version>
    steps:
      - uses: actions/checkout@v4
      - name: Choose throwaway locations
        run: |
          # Where agreements, runs and login states go, and where browsers go (throwaway). Job-level env can't use runner.temp, so set them here
          echo "GNOSIS_ECHO_USER_DATA=$RUNNER_TEMP/echo-user-data" >> "$GITHUB_ENV"
          echo "GNOSIS_ECHO_SESSIONS_DIR=$RUNNER_TEMP/echo-user-data/sessions" >> "$GITHUB_ENV"
          echo "PLAYWRIGHT_BROWSERS_PATH=$RUNNER_TEMP/ms-playwright" >> "$GITHUB_ENV"
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Install gnosis-echo
        run: |
          name="gnosis-echo-cli-${GNOSIS_ECHO_VERSION}-linux-x64.tar.gz"
          curl -fsSLO "https://gnosis-echo.com/dl/${name}"
          curl -fsSLO "https://gnosis-echo.com/dl/${name}.sha256"
          sha256sum -c "${name}.sha256"
          mkdir -p "$RUNNER_TEMP/gnosis-echo"
          tar -xzf "$name" -C "$RUNNER_TEMP/gnosis-echo" --strip-components=1
          echo "$RUNNER_TEMP/gnosis-echo/bin" >> "$GITHUB_PATH"
      - run: install-browsers --with-deps chromium
      - run: gnosis-echo accept-terms --yes
      - run: gnosis-echo run --all --json > echo-result.json
        env:
          # The value for valueFrom: password in your tests, and the pages it may be typed into
          GNOSIS_ECHO_SECRET_password: ${{ secrets.E2E_PASSWORD }}
          GNOSIS_ECHO_ORIGINS_password: https://staging.example.com
      - if: failure()
        uses: actions/upload-artifact@v4
        with:
          name: echo-evidence
          path: |
            echo-result.json
            ${{ env.GNOSIS_ECHO_USER_DATA }}/evidence
          retention-days: 7
```

- **Agreeing to the terms**: `accept-terms --yes` records, as the owner of that CI, your agreement to the [Terms of Use](/en/terms/) and [Privacy Policy](/en/privacy/) and the pledge "I will only test services I manage or am authorized to test". Read them before adding it. `run` does not work without it.
- **Pin a version**: Choose a version as above and check it with the `.sha256`. `/dl/latest/cli-linux-x64` redirects to the current version, so using it on every run would also agree to revised terms you haven't read. Reread the terms when you raise the version.
- **Throwaway locations**: Agreements and runs go to `GNOSIS_ECHO_USER_DATA`, login states to `GNOSIS_ECHO_SESSIONS_DIR`. GitHub-hosted runners start clean every time, so pointing them under `runner.temp` is enough (login states are not carried over from earlier runs). On self-hosted runners, also set `HOME` to a fresh folder each time.
- **Browsers**: `install-browsers` installs browsers with the same Playwright version as the CLI. With `--with-deps` it also installs the OS packages they need via apt (requires sudo). Use the same `PLAYWRIGHT_BROWSERS_PATH` for `install-browsers` and `run`.
- **Secrets**: CI has no OS keychain, so pass a test secret (`valueFrom: <name>`) as `GNOSIS_ECHO_SECRET_<name>`, and the pages it may be typed into as `GNOSIS_ECHO_ORIGINS_<name>` (comma-separated). A secret without pages is never typed. Pass login IDs and passwords with the environment variables in "Log in on CI" below.
- **What needs the app**: `expectAi` checks and task nodes ask the running app's AI, so they don't work in CI. Tests with `expectAi` fail. Task nodes can be skipped with `run --skip-tasks`.
- **Results**: Exit codes are `0` = all passed / `1` = some failed. Recordings, screenshots and traces are kept in `evidence/` under `GNOSIS_ECHO_USER_DATA`. They can show personal data on screen or values you typed, so keep them only on failure and check who can see them and for how long. Don't upload the whole `GNOSIS_ECHO_USER_DATA` (it includes login states).

## Common commands

```bash
gnosis-echo agent-context          # Summary for LLMs (JSON)
gnosis-echo schema                 # List of steps (actions) you can write
gnosis-echo run --all --json       # Run everything, results as JSON
gnosis-echo run --tag smoke --json # Only tests tagged smoke
```

Exit codes are `0` = all passed / `1` = some failed / `2` = usage error. Runs from the CLI also keep recordings, screenshots, and traces, which you can open later in the app.

## Log in on CI

CI (GitHub Actions and so on) has no login saved in the app. Give each account its login values in environment variables. `<ACCOUNT>` is the id in `project.yaml`'s `accounts` in upper case, with anything other than letters and digits as `_` (sections without `as` use `DEFAULT`).

| Environment variable | Value |
| --- | --- |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_USERNAME` | Login ID (the email address for Clerk) |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_PASSWORD` | Password (not needed with `--clerk`) |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_TOTP` | Authenticator key (base32 or an `otpauth://` URL; only with two-step verification) |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_ORIGIN` | Pages allowed to receive the values (`https://…`, comma separated). **Without it, the values go nowhere** |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_LOGIN_URL` | Where the login page is (`/sign-in` or `https://…`). Set it when the top page is public and login is only asked for deeper in. Environment-variable logins ignore the saved login and sign in every time |
| `GNOSIS_ECHO_ACCOUNT_<ACCOUNT>_COOKIES` | Cookies to set before logging in (`name=value; name=value`). For services that remember the device or tenant in a cookie. Set only on the `_ORIGIN` pages |

With an ID and password, echo fills the login page and logs in before running the tests.

For apps that sign in with Clerk, add `--clerk`. echo gets a Testing Token from `CLERK_SECRET_KEY` and `CLERK_PUBLISHABLE_KEY` (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` also works) to pass bot protection, and each time an account's browser opens it creates a sign-in ticket for the email address and signs in on the spot. No password is needed. Testing Tokens must be enabled in the Clerk dashboard.

```yaml
# GitHub Actions example (admin and viewer)
- run: gnosis-echo run --all --clerk --json
  env:
    CLERK_SECRET_KEY: ${{ secrets.CLERK_SECRET_KEY }}
    CLERK_PUBLISHABLE_KEY: ${{ secrets.CLERK_PUBLISHABLE_KEY }}
    GNOSIS_ECHO_ACCOUNT_ADMIN_USERNAME: ${{ secrets.ADMIN_EMAIL }}
    GNOSIS_ECHO_ACCOUNT_ADMIN_ORIGIN: https://staging.example.com
    GNOSIS_ECHO_ACCOUNT_VIEWER_USERNAME: ${{ secrets.VIEWER_EMAIL }}
    GNOSIS_ECHO_ACCOUNT_VIEWER_ORIGIN: https://staging.example.com
```

To use a login state made with another tool (a Playwright storageState JSON), pass one per account, like `--storage admin=admin.json --storage viewer=viewer.json`.

## Learn more

- [CLI reference](https://github.com/gnosis-inc/gnosis-echo/blob/main/docs/cli.md)
- [Guide for LLMs](https://github.com/gnosis-inc/gnosis-echo/blob/main/docs/llm-guide.md) — you can hand it to an LLM as is
