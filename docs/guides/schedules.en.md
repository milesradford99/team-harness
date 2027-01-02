# Scheduled tasks

Have the bot run tasks on a schedule, such as summarizing commits every day, checking for production errors every hour, or reminding you at a certain time. It can also analyze [certain messages](#run-when-a-message-arrives) as soon as they are posted in a group. This works in sandbox mode and direct mode.

## Arrange one

Just say it in a private chat, a group or the thread of a task, for example:

- "Every day at 9 am, summarize yesterday's commits"
- "Check for production errors every hour and only tell me if there are new ones"
- "Remind me tomorrow at 3 pm to publish the release"

The bot sends a card with the time, the next 3 runs, what to do and the access it uses. **It only takes effect after you check it and click "Confirm".** Only you can confirm, within 24 hours. "Confirm and run once first" lets you see a result right away.

- **Time zone**: the [time zone](install.en.md#time-zone) of the service, unless you say otherwise. Changing that later does not affect existing tasks: they keep running at the same moments, with their time zone written after the time.
- **Interval**: at least 15 minutes. A run has no time limit; the admins (or you, if there are none) get a private message after every full hour, with a button to stop that run.
- **Sending results**: every time, or only when there is something new.

## Run when a message arrives

Some messages in a group need a look as soon as they arrive, such as alerts, market notices or announcements from other bots. **Quote one of them** in the main chat and say what to do, for example:

- "Whenever one of these comes in, analyze the cause and the impact"
- "When a CI failure is posted, find the commit that caused it, at most 10 times a day"

The card shows the sender, the words to look for and which recent messages would have started it. It takes effect once you confirm.

- **Matching**: only messages of this sender in the main chat that contain any one of the words. Replies in threads, messages that mention the bot and messages from Team Harness's own bots do not start it.
- **Several in a row**: the first one is analyzed at once. Those that arrive meanwhile are added to that run. Later ones are analyzed together, at least 15 minutes after the last start.
- **How often**: at most 20 times a day unless you give another number. Beyond that, messages are only recorded and you get a private message.
- **Read-only**: others write the messages, so such a task cannot change repositories or systems, cannot use members' computers and keeps no notes. Direct mode has no sandbox and cannot enforce this, which the card says.
- **Not available**: running it now, moving it to the team group and changing the bot. Messages posted while the service is down may be missed.

Messages from other bots need the Feishu permission `im:message.group_msg.include_bot:read`. See [Connect Feishu](feishu.en.md).

## Access

Runs use your access. If the task has to write to a repository or system and you do not have access, an admin approves it once after you confirm, and this holds for every later run.

- The access belongs only to this scheduled task. Your other tasks cannot use it.
- It ends at once when you change what to do or what may be written, when the scheduled task is deleted, or when an admin revokes it. Changing only the time or name does not need a new approval.
- It is withdrawn from scheduled tasks that have been paused for more than 90 days.

Direct mode does not need approval to write.

A scheduled task can work on your own computer, for example "every day at 9 am, tidy the downloads folder on my computer"; see [Connect your own computer](computers.en.md#use-it). Once confirmed, every run can use that computer; admins can only pause or delete such a task. In sandbox mode it cannot use the team's repositories and systems.

## Results

Results go to the chat where the scheduled task was arranged, with a new thread for each run. You can ask questions or give instructions in the thread.

| Situation | What happens |
|---|---|
| Missed while the service was down | The most recent run is made up afterwards, unless it is late by more than half the interval or 12 hours |
| The computer it needs is not connected | It runs once the computer is connected, unless it is late by more than half the interval or 12 hours; then you get a private message |
| The previous run is not finished | This run is skipped |
| It needs an answer or approval, or fails | You are mentioned in the thread |
| It fails 3 times in a row | It is paused and you get a private message; fix the cause and click "Resume". An admin can also resume it in the admin console |
| You left the group, or the group was disabled | It is paused and you get a private message |

## Manage

- **In chat**: ask "which scheduled tasks are there", or say which one to change, pause, resume, skip once, run now or delete. Changes have to be confirmed again.
- **[Task page](tasks.en.md)**: see your own scheduled tasks and each run, and do the same.
- **Admin console**: admins see all of them under "Scheduled tasks". Click the state to run, pause, move or delete one, or the bot to change the bot and model; the result is shown by itself. Access is revoked on the page of the scheduled task. Those waiting for write approval or paused automatically appear under "Overview", where you can approve or resume them. One paused by an admin can be resumed by an admin or the person who arranged it; one paused by that person can only be resumed by them. Only the person who arranged it can create or change it.

<img src="../assets/en/schedules.png" alt="The list of scheduled tasks in the admin console; click the state to run, pause, move back or delete one">

### Run it now

Admins can click the state in the list and choose "Run it now" to make up a missed run or check that a problem is solved. The run uses the identity of the person who arranged it and the content they confirmed, does not affect the schedule, and they are notified. One that a person paused has to be resumed first.

### Change the bot and model

Admins can click the bot in the list, select several scheduled tasks, or use "Bot and model" on the page of one. The person who arranged it is notified; what to do and the approved access do not change.

- **Bot**: for scheduled tasks in groups or moved to the team group, a new bot that is not in the group is added and, once you confirm, enabled; the person who arranged it need not message it first. For those in private chats, if that person has never sent the new bot a message, they are asked to, and the change completes when they do.
- **Model**: the same as the bot by default. If you choose one, it uses the model account of that bot and is verified before saving; when changing several, each bot and model is verified only once. It only affects scheduled runs. Questions in the thread still use the model of the bot.
- If you change the bot without choosing a model, a model chosen earlier is replaced by that of the new bot, and the notice says so.

<img src="../assets/en/schedules-setup.png" alt="Clicking the bot in the list of scheduled tasks to change the bot and model">

### Move to the team group

With many scheduled tasks, admins can send all results to one team group:

1. Set the team group under "Scheduled tasks": choose an enabled group or create one. If you later choose another, scheduled tasks still running in the old one are listed, and you can move them all at once or leave them.
2. Click the state of a scheduled task, or select several, and choose "Move to the team group". The person who arranged it and the bot are added if they are not in the group; if the bot has to be enabled there, you are told before you go ahead.

- One arranged in a private chat only moves once the person who arranged it agrees. Until then you can remind them or withdraw the request on its page.
- After the move it is seen and managed in the team group, and the old chat only says that it moved. If the person leaves the team group, notices that need them are sent privately.
- Scheduled tasks in groups that can read sensitive repositories, or that use tools limited to certain groups, cannot be moved, and such groups cannot be the team group.
- If the group requires approval to join, the group owner or an admin has to agree; then click "Retry" on its page.
- Moving only affects later runs, and you can move it back at any time.
- Adding people and bots to the group needs the Feishu permission `im:chat.members:write_only`; without it, add them yourself. See [Connect Feishu](feishu.en.md).

<!-- English version of docs/guides/schedules.md at 1cdd27b6a575 -->
