# Connect your own computer

Agents can work on members' own Mac, Windows or Linux computers: run commands, read and write files, and use apps on the screen. Both run modes support this; sandbox mode only with Claude Code. [The differences are below](#differences-between-the-two-modes).

## Admins: enable it

1. In direct mode, install bubblewrap on the server first, for example `sudo apt install bubblewrap`. In sandbox mode it is already there.
2. Open "Members' computers" in the admin console, choose the internal address of this server and enable it.
3. If the server has a firewall, open the two ports shown on the page to the internal network: the first is for connections, the second is only open while someone is pairing. **Do not open them to the internet.**
4. When a member asks for the first time, the bot sends the admins a private message. Click "Approve", or approve it under "Overview" in the admin console.

The same page then shows who connected which computers, and lets you withdraw access at any time.

## Members: connect

1. Send the bot "connect my computer" in a private chat.
2. Follow the card: open Terminal (PowerShell on Windows) on your computer, paste the command and press Enter. The command is valid for 10 minutes and works once.
3. Check that the Feishu account on the screen is yours, type `y` and press Enter.
4. In Feishu, check that the 6 digits match and click "Confirm the pairing".
5. To control the screen on macOS, also turn on "Accessibility" and "Screen Recording" for the terminal app that runs the command, under "System Settings > Privacy & Security". The system asks you to quit and reopen the app; then connect again as described below. You need not pair again.

The first time downloads about 200 MB. The computer has to be on the same internal network as the server and able to reach the internet for the download.

## Use it

Message the bot privately and say that it should work on your computer, for example "on my computer, sort the screenshots on the desktop by date". You are asked to confirm once, before a task first uses the computer.

- **Disconnect**: close the window on the computer, or send "disconnect my computer". Running tasks stop.
- **Connect again**: on macOS and Linux, run `~/.team-harness-computer/connect.command` in a terminal; on macOS and Windows you can also double-click "Team Harness" on the desktop. This can only be done on the computer, and you need not pair again.
  macOS grants permissions per app. The desktop icon usually opens the system's Terminal, so if you granted them to another terminal app, grant them to Terminal as well.
- **Unpair**: send "unpair my computer". To use it again you have to pair again.
- **Uninstall**: unpair, then delete `.team-harness-computer` in your user directory and the icon on the desktop.

## Good to know

- The agent runs as your own user on the computer and can do whatever you can, including opening websites you are signed in to. There is no sandbox, so only give it tasks you are comfortable with.
- Only you can use your computer. Admins and other members cannot.
- Neither the team's credentials nor the agent's sign-in are sent to your computer.

## Differences between the two modes

| | Sandbox mode | Direct mode |
|---|---|---|
| Where the agent runs | On your computer | On the server, working on your computer over the connection |
| Supported agents | Claude Code | All |
| Using the team's repositories and systems in the same task | No, split it into two tasks | Yes |
| Conversation | Stored on your computer | Stored on the server |
| Sleep or no network for over 1 minute | The task stops | Commands on the computer stop, the task continues and can use the computer again once it reconnects |

**Risk in direct mode**: the agent can work on the server and also reads content on your computer. If the computer is infected, or a web page contains misleading instructions, the server may be affected. Do not use it on files and web pages from unknown sources.

<!-- English version of docs/guides/computers.md at fd38d481b523 -->
