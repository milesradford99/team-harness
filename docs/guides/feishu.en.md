# Connect Feishu

> Mention the bot in a group, or send it a private message, to ask questions and submit tasks. Group messages that do not mention the bot are only used as context.
> The Feishu menu names here were checked in December 2026. If they have changed, go by the Feishu pages.

The service receives Feishu events over a persistent connection, so its machine needs no public IP address, only access to `open.feishu.cn`. Only custom apps of an organization are supported.

## Create it with one click (recommended)

1. Run `team-harness` and click "Create the app in Feishu" in the "Feishu" step.
2. Confirm with your account on the Feishu page that opens. The bot, permissions, events, callbacks and persistent connection are configured automatically, and the account that confirms becomes the first admin.
3. Return to the setup wizard and look at the checks. Missing permissions are listed one by one with what they affect.

If you already have an app, choose "Use an existing app", and Feishu lists the permissions to add.

If your organization does not let employees create apps, or requires approval for it, set it up by hand as described next.

## Set it up by hand

### 1. Create the app

> [!IMPORTANT]
> Create a separate app for Team Harness. When several programs connect to the same app, Feishu sends each message to one of them at random, and messages get lost.

1. In the [Feishu developer console](https://open.feishu.cn/app), create a **Custom App** and note the App ID and App Secret under **Credentials & Basic Info**.
2. Under **Add Features**, add **Bot**.
3. Under **Permissions & Scopes**, choose **Batch import/export scopes** and paste:

```json
{
  "scopes": {
    "tenant": [
      "im:message.group_at_msg:readonly",
      "im:message.p2p_msg:readonly",
      "im:message:send_as_bot",
      "im:chat:readonly",
      "im:chat.members:read",
      "im:chat.announcement:read",
      "im:message.group_msg",
      "im:message.group_msg.include_bot:read",
      "im:message:readonly",
      "im:message:update",
      "cardkit:card:write",
      "im:message.reactions:write_only",
      "im:resource",
      "im:chat.members:write_only",
      "im:chat:create",
      "application:application:self_manage"
    ],
    "user": []
  }
}
```

| Permission | Used for | Without it |
|---|---|---|
| `im:message.group_at_msg:readonly` (required) | Receiving group messages that mention the bot | The bot cannot respond to any mention |
| `im:message.p2p_msg:readonly` | Receiving private messages | The bot cannot be used in private chats |
| `im:message:send_as_bot` (required) | Replying in threads and sending approvals privately | The bot cannot send messages |
| `im:chat:readonly` (required) | Reading group names and recognizing external groups | The bot does not respond in any group |
| `im:chat.members:read` | Reading the names of group members | Some members only show as "User" |
| `im:chat.announcement:read` (required) | Reading the group announcement, which adds to the prompt in that group | The agent does not follow what is in the group announcement |
| `im:message.group_msg` | Reading the discussion before the bot was mentioned | The agent lacks context |
| `im:message.group_msg.include_bot:read` | Receiving what other bots post in groups | Messages from other bots do not start tasks that [run when a message arrives](schedules.en.md#run-when-a-message-arrives) |
| `im:message:readonly` | Reading earlier messages of a thread | Same as above |
| `im:message:update` | Updating cards already sent | Results are sent as new cards |
| `cardkit:card:write` | Showing answers as they are written | Answers only appear once they are complete |
| `im:message.reactions:write_only` | Adding a reaction when a message arrives | No sign that the message arrived until the answer starts |
| `im:resource` | Sending images and files to threads | Files made by the agent cannot be sent |
| `im:chat.members:write_only` | Adding members and other bots to the team group | When [moving scheduled tasks](schedules.en.md#move-to-the-team-group), you add members and bots to the group yourself |
| `im:chat:create` | Creating the topic group automatically | You create the group and add the bot yourself |
| `application:application:self_manage` | Checking the app's events and callbacks | Cannot be checked automatically; try it in a group |

`im:message.group_msg` is a sensitive permission and may need review by an admin of your organization, so request it early. The **availability** of the app should include everyone who approves; otherwise approval cards cannot reach them privately and are shown in the thread instead.

### 2. Enter the app credentials

Run `team-harness`, choose "Set it up by hand" in the "Feishu" step, and enter the App ID and App Secret. For Lark or a self-hosted server, enter the address of its open platform under "Use Lark or a self-hosted server".

They are saved once verified. If verification fails, the page gives the reason and the existing configuration does not change.

The wizard then starts the service and creates the group.

### 3. Configure events and callbacks

Feishu only saves the subscription method while the persistent connection is online ([official documentation](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case)), so do this after the service has started.

1. Under **Events & Callbacks**, in **Event Configuration**, set the subscription mode to **persistent connection** and add the event `im.message.receive_v1`.
2. In **Callback Configuration**, also set the subscription mode to persistent connection and add the callback `card.action.trigger`.
3. Create and publish a new version, and wait for an admin to approve it.
4. Add the bot to a group. Topic groups and ordinary groups both work.

After each later change to permissions or subscriptions, publish a new version for it to take effect.

## Use another app

Open the settings of the first bot under "Bots" in the admin console and click "Use another app" under "Feishu app". The app is only replaced once the new one is verified, and you can cancel on the way.

Afterwards:

- Admins, authorized members and enabled groups stay the same, but the new bot has to be added to the groups.
- If the new app belongs to another organization, the old members are not recognized. Choose the admins again on the page.
- It takes effect immediately. Running tasks finish, but cards sent by the old app are no longer updated and their buttons no longer work; results are sent as a new message.

## Add more bots

One service can run several bots. Each has its own Feishu app, agent, model and run mode. For example, one bot answers questions with a cheap model in the sandbox, while another works on this machine [directly](direct.en.md#use-it-alongside-bots-in-sandbox-mode) to write code.

1. Click "Add a bot" under "Bots" in the admin console, enter a name, choose the groups to use it in, and confirm its creation in Feishu. You can also enter the credentials of an existing app.
2. Click its agent, [account](accounts.en.md) or model to change it; it is saved once verified. The run mode and [network line](line.en.md#set-it-for-each-bot) are under "Advanced settings" on its settings page.
3. A bot that is already in the chosen groups adds the new one, and it is enabled automatically. If that fails the reason is shown, for example that the group requires approval to join; fix it and try again under "Groups" on the settings page. This is also where you turn it on for other groups later.

<img src="../assets/en/bot-add.png" alt="Add a bot: enter a name and select the groups to use it in">

Adding and changing take effect immediately, without restarting the service. To change the account or model of several bots at once, [select them in the list](accounts.en.md#change-several-bots-at-once).

<img src="../assets/en/bots.png" alt="The list of bots: agent, account, model, plan usage and state of four bots; click to change, or select several to change them together">

- **Shared**: members, permissions, approvals, repositories, connected systems, notes and usage. Asking another bot does not give anyone more access.
- **Separate**: conversations, working directories and models. Accounts can be shared or separate. If you mention two bots in the same thread, each works on its own and both see the messages of the thread.
- **Tasks in the same group**: any bot can tell you about, add to or stop the tasks of the group, including those started by another bot. What you add is still done by the original bot, and the result is sent by the bot you mentioned. In private chats, each bot has its own tasks.
- **Groups**: an admin enables every sandboxed bot other than the first one separately in each group, because group content, including its tasks, is sent to that bot's model provider.
- **Approvals and notices** are sent privately by the first bot. The card says which group, bot and task it is about. Once approved, the original bot continues.
- **Bots** do not respond to each other.

All apps must belong to the same organization.

## How to use it

The first time the bot is mentioned in a group, the admins receive a request to enable it. Once approved, the task continues automatically. Members of an enabled group can also message the bot privately.

| Where | What happens |
|---|---|
| Mentioning the bot in a thread | One thread is one session. The task runs right there |
| Mentioning the bot in the main chat of an ordinary group, or a private chat | What can be answered right away is answered. For changes, commands or longer investigations, the bot says how it understood the request and starts a task in the background. Several can run at once |

A task submitted in a thread has one card, where its steps, approvals and result are updated. If you add something while it runs, the original card keeps its content, and further progress and the result appear in a new card below your message.

A task in the main chat only shows one line with its name and state. When there is a result or a question, the bot replies in the main chat and mentions the requester, so there is no need to watch the task. To see the whole process, click the name of the task to open its thread. (When the bot starts a task or passes something on to one, the name also appears above its reply and can be clicked.) Mention the bot there, or just reply in a private chat, to continue the task; you can also say it in the main chat and the bot passes it on. Tasks in the same chat see each other's state and conclusions, and message each other when needed; those messages appear in both threads.

| Action | Effect |
|---|---|
| Describe a task | Work starts, with the earlier discussion as context |
| Ask in the main chat how a task is going, or ask to stop one | You get its current progress, or it is stopped |
| A task needs a question answered | If the chat already contains a clear answer it is used, and the thread of the task notes the answer and where it came from; otherwise the requester is asked in the main chat |
| Send images, files, combined forwards or cards, then mention the bot | The agent can read them. Up to 30 MB per file. Images and files inside a forward cannot be read; send them directly |
| The requester mentions the bot again while the task runs | The agent reads it after the current step. A new card with the further progress and result appears below; the original card keeps its steps and content and is no longer updated. Messages from others queue, and the card says why |
| Ask it to wait for the checks or review of a PR, or until a certain time | The task ends without using resources and continues when there is a result. The card shows what it waits for and until when, and you can cancel at any time. Checks and reviews are only supported on GitHub |
| The task has answered but background tasks are still running | The card shows the result and the background tasks. When they finish, the bot may update the result; click "Stop waiting" if you do not need that |
| A task opened a PR | The PR is followed after the task ends. When a check fails, it conflicts with the target branch or a member of the repository leaves a review, the task continues and pushes, until the PR is merged or closed. It is never merged automatically. The latest card shows this and lets you cancel. Stopping a running task only pauses it; continuing the task in its thread resumes it. After 7 days without changes it stops, and the requester can click "Follow again". A PR can only be followed by one task. GitHub only |
| Ask for a command that takes hours | The task ends while the command runs in the background, and continues with the result when it is done. The card shows how long it may run and lets you stop it. Only for bots in direct mode; see [Background tasks](direct.en.md#background-tasks) |
| Ask for a web service | It runs in the background; its address is on the latest card and you can stop it there. Also direct mode only |
| Ask for images, reports or other files | They are sent to the thread when the task is done, and also to the main chat if the task was submitted there |
| Code has to be written without permission | The owner receives an approval card with "Approve once" and "Reject". Admins can also grant long-term access |
| Mention the bot with "who can edit order-service" | Shows who has access and who granted it. Admins can revoke it right there |
| Mention the bot with `/whoami` or `/scope` | Shows your own number, or what this group can read |

Private chats are only for members of enabled groups. They can read business repositories but not sensitive ones; write access is the same as in groups. The bot does not respond in groups with external members. Mentions received while the service was down are not run after 10 minutes; the bot asks you to submit them again. If a thread has no new task for 7 days, files sent in it are deleted from the machine of the service. The originals in Feishu are not affected.

## Check the deployment

Before real use, go through this once:

1. Send a few messages in a group and make sure the bot does not respond.
2. Mention the bot with a question and make sure an admin receives the request to enable the group. Once enabled, the answer should refer to the earlier discussion.
3. Have someone who is not an admin ask for a code change and make sure the owner receives an approval card. Reject once, then approve once, and check the results.
4. Look at the cards on a phone: answers should appear gradually and buttons should work.
5. Message the bot privately. Ask something it can answer directly, then ask for two code changes at once. The bot should say what it will do and show two task names; when done, it replies in the main chat; clicking a task name opens its thread to continue. Repeat this in an ordinary group.

To try it without model costs, connect a simulated model and code platform to the real Feishu from the source directory. One person can do this. Prepare two topic groups with only yourself and the bot, then run:

```bash
npm run demo -- --feishu cli_your_app_id
```

The terminal asks for the App Secret and the reply to `/whoami`, then tells you what to send at each step and what to expect. It takes about 15 minutes. The script changes permissions by itself; when you exit, the demo data and App Secret are deleted. A running Team Harness service cannot use the same app at the same time.

## Other settings

- **Proxy**: set `HTTPS_PROXY` before you start the service or run `service install`. This needs Node.js 22.21, 24.5 or later. To ignore the proxy of the terminal, set `NODE_USE_ENV_PROXY=0`. If the proxy uses its own CA, also set `NODE_EXTRA_CA_CERTS`.
- **Fewer Feishu API calls**: Feishu limits API calls per month. Add `"stream": false` under `feishu` in `~/.team-harness/config.json`, or turn off "Show answers as they are written" under "General settings". It takes effect immediately, and cards are then only updated when a step changes and at the end.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| The bot does not respond to a mention | Click "Someone cannot use it? Find out why" under "Members" in the admin console, choose the member and go through the checks. If that does not settle it, look at "Service status". If the persistent connection cannot be made, check the App ID and App Secret; if it is fine, check that `im.message.receive_v1` is subscribed, the version is published and the bot is in the group |
| It responds only sometimes, or another program replies | Another program is connected to the same app. Stop it or use another app |
| Answers ignore the earlier discussion | The permission `im:message.group_msg` is missing. If the group turned off **New members can view chat history**, threads from before the bot joined cannot be read either |
| The bot does not respond to private messages | The permission `im:message.p2p_msg:readonly` is missing, or no new version was published after adding it |
| You are told that private chats are only for members of enabled groups | Join an enabled group, or ask an admin to enable one you are in |
| It cannot be confirmed whether there are external members | The permission `im:chat:readonly` is missing, or no new version was published after adding it |
| You are told that the group has external members | Use an internal group |
| Approvers receive no private message | Add them to the availability of the app and publish a new version |
| Clicking a card button shows an error | The callback `card.action.trigger` was not added, or callbacks are not subscribed over the persistent connection |

<!-- English version of docs/guides/feishu.md at dec4425888d3 -->
