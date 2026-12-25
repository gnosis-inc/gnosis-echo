---
title: Test a target behind an IP restriction
navTitle: IP-restricted targets
section: guide
order: 17
description: Test a target that is only reachable through a VPN or a company proxy, from echo on your own PC
keywords: IP restriction, IP allowlist, VPN, WireGuard, bastion, SSH, SOCKS, IAP, proxy, PAC, intranet, staging, allowed network, HTTPS_PROXY, proxy-server, cannot reach
related: login, cli, data-location
---

You can test a target that only opens from a specific network, VPN or proxy from echo on your own PC. echo uses your PC's VPN and proxy settings as they are, so **if your usual browser can open the target, echo can reach it too**. If it can't, connect your PC to the VPN or allowed network first.

## Which routes echo uses

| How you connect | Browser tabs | Running tests in the app | CLI `run` |
| --- | --- | --- | --- |
| The OS VPN | Used | Used | Used |
| The OS proxy settings (including PAC) | Used | Used | Used |
| The `HTTPS_PROXY` / `HTTP_PROXY` environment variables | Not used | Not used | Not used |
| The `--proxy-server` launch argument | Used | Used | Not applicable |

- Put the proxy in the OS settings (on a Mac: System Settings → Network → the network you use → Details → Proxies). echo does not use a proxy that is only set as an environment variable in the terminal.
- For a target whose name only resolves through the proxy, it can take a while before the test starts (the check that the target is up does not go through the proxy). The test itself reaches the target through the proxy.

The table above was checked on a Mac. Windows, Linux, and running on Firefox or WebKit have not been checked yet.

## Connect to a VPN inside echo only (WireGuard)

You can route just the test target through the other side's VPN, without connecting your whole PC. Get a WireGuard config file (`.conf`) from them (the customer) and import it into echo. echo sets up the VPN inside echo only and does not touch the OS VPN, so other apps and administrator rights are not affected.

1. Import the config file under a name: `gnosis-echo net add customer-vpn --file ./wg0.conf`
2. Add the line `net: customer-vpn` to the target's `project.yaml`
3. Check that it connects: `gnosis-echo net check` (without a name, it checks the `net` in `project.yaml`)

- For such a target, browser tabs, running tests in the app and the CLI `run` all go through that connection.
- The imported content is stored encrypted in echo on this PC. `project.yaml` holds only the name, so the keys never go into the shared git repository. Each teammate who tests the same target imports their own config file under the same name.
- Get one config file per person (PC). If two PCs use the same config file, the VPN cannot tell which one to answer, and both keep dropping and reconnecting.
- Only the destinations in the config file's `AllowedIPs` go through the VPN. Other destinations use the normal route. Names are resolved with the config file's `DNS`.
- If the connection is not imported or the other side does not answer, echo stops before starting the tests and tells you why (it is not counted as a test failure).
- List connections with `gnosis-echo net list`, and remove one with `gnosis-echo net rm customer-vpn`.

## Go through a bastion (command relay)

When the target only opens from a fixed IP, you can send just the target through a bastion that has that IP (a server you can SSH into). echo starts the command you give (`ssh -D` and so on) and sends traffic through the SOCKS5 it opens. Like WireGuard, it does not touch the OS proxy or VPN.

1. Write the config as JSON (for example `bastion.json`)

   ```json
   {
     "kind": "command",
     "command": ["/bin/zsh", "-lc", "exec gcloud compute ssh my-bastion --zone=asia-northeast1-b --project=my-project --tunnel-through-iap --quiet -- -N -D 127.0.0.1:{port} -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=2"],
     "direct": ["identitytoolkit.googleapis.com", "securetoken.googleapis.com"],
     "readyTimeoutSeconds": 60
   }
   ```

2. Import it: `gnosis-echo net add bastion --file ./bastion.json` (you can also import it in the "VPN" settings screen)
3. Add `net: bastion` to the target's `project.yaml` and check it with `gnosis-echo net check`

- `command` is the command and its arguments. No shell is used, so for something like `gcloud` that needs your PATH or login settings, write `/bin/zsh -lc` yourself as above. You can also write it directly, like `ssh -N -D 127.0.0.1:{port} bastion`.
- `{port}` is replaced with a free port echo picks. The command should open SOCKS5 on 127.0.0.1 at that port.
- Names are resolved on the bastion side. If the bastion drops, traffic to the target fails. echo never switches to connecting directly from your PC (it restarts the command once the next time it is used).
- Only the hosts in `direct` connect directly from your PC, and only for HTTPS (port 443, exact host name match). Use it for things like sign-in APIs that the bastion side rejects. IPs are not allowed.
- Internal IPs such as `169.254.169.254` (metadata), `10.x`, `192.168.x` and `100.64.x`, names without a dot such as `localhost`, and `*.internal` and `*.local`, are never sent through the bastion. Names that resolve to internal IPs on the bastion side cannot be stopped this way, so use a bastion meant for testing.
- If the command does not open SOCKS within `readyTimeoutSeconds` (60 by default), or exits first, echo stops with the last few lines of the command's errors. If the command reports progress on standard error (for example, while signing in again), echo keeps waiting past that limit for up to 90 seconds after the last output, and 3 minutes in total.
- echo runs `command` on this PC as it is. Read a config you received from someone before importing it.
- The imported content is stored encrypted. Lists, screens and records show only the command name (for example `zsh → gcloud`) and `direct` (when it cannot connect, the last few lines of the command's errors too).
- When there is no traffic for 15 minutes, or you remove the connection, the command is stopped too.

## If it can't reach the target

- Check again that your usual browser can open it. After reconnecting the VPN, reload the echo tab.
- If you need to route echo alone through a company proxy, let us know from [Report a problem or ask a question](/en/help/report/).
- Running while nobody is watching (after you close your PC) is not possible yet.
