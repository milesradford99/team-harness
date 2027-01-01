# Task page

See everything that needs you in one place, on a computer or phone: approve, answer and look at results. Everyone only sees their own tasks.

<img src="../assets/en/tasks-desktop.png" alt="The task page on a computer: filters on the left, tasks in the middle, the open task with two answers to choose from on the right">

<img src="../assets/en/tasks-phone.png" alt="Four screens on a phone: to do, answering a question, looking at a result, and an approval in dark mode">

The device that opens the page has to be on the same internal network as the server. It works in sandbox mode and direct mode.

## Admins: enable it

1. Open "Member task page" in the admin console, choose the internal address of this server and click "Enable".
2. If the server has a firewall, open the port shown on the page to the internal network. **Do not open it to the internet.**
3. `bubblewrap` has to be installed on the server. In sandbox mode it already is.

<img src="../assets/en/tasks-settings.png" alt="Member task page in the admin console: address, port and signed-in devices">

The same page then shows who is signed in on which devices, and lets you sign one out.

## Members: sign in

1. Send the bot `/tasks` in a private chat.
2. On the device you want to use, click "Open the task page" in the reply. The link is valid for 10 minutes and works once. It signs in as you, so do not forward it.

In Feishu, the task page opens inside Feishu; on a computer this needs Feishu 7.5 or later. Devices that signed in with the system browser before keep working, but new links no longer open it.

Sign in once on your computer and once on your phone, sending `/tasks` for a new link each time. After 30 days without use you have to sign in again.

Send `/tasks off` to sign out all devices. Do this at once if you lose one.

## Use it

**To do** lists the tasks that need you:

| Category | What you can do |
|---|---|
| Needs your approval | Approve once or reject. Long-term approval is given by admins on the card in the chat or in the admin console |
| Needs your answer | Choose options or type your own answer; several questions are submitted together |
| Failed, your decision | Retry, give further instructions, or click "Got it" |
| Needs your review | Open the PR. It disappears once merged or closed |
| Schedule to confirm | Check the time and content, then confirm. Write access is still approved by an admin on the card in the chat or in the admin console |
| Schedule was paused | See why, then resume it |
| Has a result for you | Click "Got it", or give further instructions |

- A task you have dealt with comes back when it has a new result.
- Once the page is enabled, result cards in the chat also have "Got it". Both stay in sync.
- Tasks that ended before it was enabled count as dealt with.
- **Later**: choose when to put it back in to do.
- **Pin**: keep a task first in its category. This only affects you.
- **Search**: find any of your tasks by name, by what you said or by the answer, however old.
- **New task**: starts in your private chat with the bot by default. You can also choose a group where you have used the bot before; everyone in it can see the task.
- What you send on the task page also appears in the chat.

### Scheduled tasks

"Scheduled tasks" on the left of a computer, or "Scheduled" at the bottom of a phone, lists the [scheduled tasks](schedules.en.md) you arranged and when they run next.

<img src="../assets/en/tasks-schedules.png" alt="Scheduled tasks on the task page: filters on the left, the list in the middle, time, content, access and runs on the right">

- Open one to pause it, resume it, skip the next run, run it now or delete it, and to see each run.
- To change it, type what to change, and the bot sends a new card to confirm.
- Only the latest result of a scheduled task appears in "To do".

### On a computer

A wide enough window has three columns: filters by state or group, the list, and the open task. When you finish one, the next opens by itself.

| Key | Action |
|---|---|
| `J`, `K` | Next, previous |
| `1`, `2`, `3` | Choose an answer |
| `E` | Got it |
| `H` | Later |
| `R` | Retry |
| `P` | Pin |
| `Z` | Undo |
| `C` | New task |
| `/` | Search |

When typing an answer, `Enter` sends it and `Shift+Enter` starts a new line. Approve and reject have no shortcut, to avoid mistakes.

### On a phone

- The circle on the right of the list is "Got it".
- "One by one" goes through the tasks and opens the next when you finish one.
- Swipe a task left for later. Swiping a task with a result to the right is the same as "Got it".
- **All** includes tasks that are running, waiting, put off or finished in the last 7 days, grouped by state or by group.

## Good to know

- Content is encrypted between the device and the server, so others on the network cannot see it. But someone who can alter internal traffic, for example by controlling the router, can replace the page and act as you. Do not enable it if people you do not trust are on the company network.
- For groups that can read sensitive repositories, tasks only show their name and a link to the chat, and can only be found by name and group.
- Categories go by the state of a task, not by what the answer says. If an agent asks a question in plain text or writes that it could not finish, the task appears under "Has a result for you".
- It does not open when the device is outside the internal network.
- Accounts in different channels, such as Feishu and Slack, have separate lists of tasks.

<!-- English version of docs/guides/tasks.md at 01dbd6d754d5 -->
