# Network line

> Sends the agents' requests to the model through a given VPN and ISP exit. Opening web pages, pulling code, installing dependencies and other requests in tasks are not affected.
> It is off by default. Before you enable it, make sure your use complies with the terms of the model provider.

## Prepare

- **VPN**: run your VPN software on this machine with an HTTP or mixed proxy port, such as `127.0.0.1:7890`. Team Harness does not manage the VPN software; set it to start with the machine.
  - **On a Mac or on Windows**: the service runs in a virtual machine, and `127.0.0.1` entered below is this computer. Turn on the VPN software's system proxy and use the same port for it; the virtual machine lets through only the port of the system proxy. After you change the system proxy, the new port is let through within about 5 seconds, without a restart.
- **ISP (optional)**: the host, port, account and password of a SOCKS5 exit.

## Enable it

1. Open "Bots" in the admin console and click "Set up" in the "Network line" row. The model step of the setup wizard has the same entry, so you can do this before configuring a model.
2. Enter the local proxy address of the VPN, and the ISP if you have one, then click "Test the line".
3. Check the exit IP and region shown and click "Confirm the exit and enable it".

Once the page says "The changes are in effect", new tasks use the line. The service need not be restarted.

Enabling verifies the model over the line. If the line works and only a sign-in or API key has expired, the line is still enabled; then sign in again or replace the API key as described on the page.

`team-harness doctor` checks the line at any time.

## Set it for each bot

All bots share one line and use it by default. Open a bot's settings under "Bots", expand "Advanced settings" and turn "Reach the model through the network line" under "Network" on or off. It takes effect immediately and does not affect running tasks. To set several at once, select them in the list of bots and click "Network line".

<img src="../assets/en/bot-settings.png" alt="A bot's settings: run mode, backup accounts and network under advanced settings, where the network line can be turned off">

<img src="../assets/en/line-per-bot.png" alt="The network line page lists which bots use the line, and each can be turned on or off">

- **On**: verified over the line first and saved only if that works. If the line fails later, tasks fail and never fall back to this machine's network.
- **Off**: model requests leave directly from this machine, and the model provider sees its address. A failure of the line has no effect.
- New bots start with the settings of the first bot.
- Switching the run mode of one bot does not affect the line of others.

## Once enabled

This applies to bots that use the line.

| Situation | What happens |
|---|---|
| The VPN or ISP is unavailable | Tasks pause; the card says "The network line is down" and where it failed. They continue when it recovers; after more than 24 hours you have to click "Retry". This machine's network is never used instead, and the ISP is never skipped |
| The line stays down | The admins get a private message only once it has been down for about 90 seconds, so a brief glitch causes none. The message names the affected bots; another follows when it recovers, naming the members whose tasks will continue. Bots in sandbox mode and direct mode are reported separately |
| An ISP is configured and the exit IP changes | Model requests are stopped and the admins get a private message. They resume when the exit is back to what it was, and interrupted tasks continue |
| No ISP is configured and the exit region changes | Same as above. A change of IP alone is fine, because it changes when the VPN switches nodes |
| The line goes down during a task in direct mode | The card says that the network line is down and that it is retrying. A Google login cannot be renewed meanwhile; this shows as the line being down, not as signed out |
| A task visits a website of the model provider directly | Refused in sandbox mode; sent over the line in direct mode |

The exit is checked when the service starts and then when tasks run, at most once every 10 minutes. Without tasks, no requests are sent. Without an ISP, do not set the model provider to connect directly in your VPN software: requests between two checks would leave from this machine.

## Differences between the two modes

| | Sandbox mode | Direct mode |
|---|---|---|
| Guarantee | Enforced by the system: the process that sends requests has no other way out | Relies on the agent respecting the proxy settings, checked in every task |
| Web search | Over the line | Over the line |
| Sign-in and telemetry requests | Not applicable | Over the line |

In direct mode, also note:

- For models other than those of Anthropic and OpenAI, enter the provider's domains under "Advanced settings".
- [Viewing and changing models](direct.en.md#view-and-change-models) in the admin console also uses the line.
- The page lists recent hosts that did not use the line, so that you can spot missing domains.
- If a check finds a model request that did not use the line, that task and new tasks are stopped and the admins get a private message. Add the domain on the "Network line" page, test it again and enable it to resume.
- The ISP password is stored on this machine, and agents can read it.

## Signing in to a separate account

Enable the network line before you sign in to a [Claude account](direct.en.md#sign-in-to-a-separate-claude-account) or [Google account](direct.en.md#use-google-antigravity). Once enabled:

- Submitting the authorization code, renewing, checking the account, signing out, and running `team-harness claude` in a terminal all use the line. If the line is down or its exit has changed, they fail instead of using this machine's network.
- **Team Harness does not control the browser that opens the sign-in link.** Anthropic or Google sees the address of the browser's network, so use a browser with the same exit. If you configured an ISP, the browser also has to use the proxy of that ISP; with only the VPN on, they see the exit of the VPN.
- If you change the line while signing in, you need a new sign-in link.
- It cannot be combined with `team-harness claude --settings`, which would replace the proxy settings of the line.

## What it does not do

- It only changes the network exit, not the time zone, language, account or content of requests.
- Using `claude`, `pi` or `agy` in a terminal, or taking over a session with `team-harness takeover`, uses this machine's own network. The separately signed-in Claude Code described above is the exception.

## Disable it

Choose "Disable the network line" under "Network line" on the "Bots" page of the admin console. It takes effect immediately. Disable it before you roll back to an old version that does not support it; if you changed the configuration after upgrading, restore the old one as described in [Model accounts](accounts.en.md#upgrade-from-an-old-version).

<!-- English version of docs/guides/line.md at 25a8f9812ed0 -->
