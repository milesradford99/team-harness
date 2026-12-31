# Model accounts

> An account is the credential an agent uses to access its model. They are managed under "Model accounts" in the admin console. Several bots can share one, or each can have its own.

<img src="../assets/en/accounts.png" alt="The list of model accounts: an API key, a Claude account and a Google account, which bots use each, the sign-in state and plan usage">

| Type | Used by | Where the credential is stored |
|---|---|---|
| Claude account | Bots in [direct mode](direct.en.md) with Claude Code | By the official Claude Code program, in a separate directory per account |
| Google account | Bots in direct mode with [Antigravity](direct.en.md#use-google-antigravity) | By Google's official program, in a separate directory per account |
| API key | Bots in sandbox mode | In `secrets.json` on this machine, which agents in the sandbox cannot read |

Bots in direct mode can also use the sign-in already on this machine, and then need no account.

## Add one

Click "Add an account" under "Model accounts" in the admin console and choose a type:

- **Claude account**: open the sign-in link, authorize it and paste the authorization code back. See [Sign in to a separate Claude account](direct.en.md#sign-in-to-a-separate-claude-account).
- **Google account**: the same steps; see [Use Google Antigravity](direct.en.md#use-google-antigravity).
- **API key**: choose the provider and enter the API key and the name of a model to verify it with.

It is saved only once verified. You can also add one in the settings of a bot; other bots can then choose it too.

## Assign it to bots

Under "Bots", click the account of a bot and choose another. It is saved once verified and takes effect immediately. If the account you need is missing, sign in or add it in the same place. Sandbox mode can only use API keys, and direct mode only signed-in accounts. When you change to an API key of another provider, choose a model as well. Running tasks keep the old account, which can only be deleted once they are done.

- New bots start with the account of the first bot.
- After changing to another Claude account, existing threads continue their conversation. After changing Google accounts, existing threads start a new conversation, and the agent is given the earlier messages of the thread again.
- Bots that share an account share its usage and quota.

### Change several bots at once

<img src="../assets/en/bots-many.png" alt="Changing the account of four bots selected in the list: two will change, two will not because they are in sandbox mode">

1. Select several in the list of "Bots" and click "Change account". "Change model" and "Network line" work the same way; the network line has to be set up first.
2. Choose an account. The page lists which bots will change, which will not, and why. If the account you need is missing, add it here; you then return to your selection.
3. Click "Verify and change". Each bot is verified separately. Those that pass change at once; the others stay as they were, with the reason, and can be retried one by one.

<img src="../assets/en/bots-many-result.png" alt="The result: which bots were changed and why others were not; those that failed can be retried or given another model">

When changing to an API key of another provider, enter one model name for all of these bots.

## Plan usage

<img src="../assets/en/plan-usage.png" alt="Plan usage on the page of an account: 83% of the 5-hour quota and 41% of the weekly quota used, and when each resets">

For Claude and Google accounts on a subscription plan, "Overview" and "Model accounts" show how much of the 5-hour and weekly quota is used and when it resets. The numbers update with tasks, or when you click "Refresh" on the page of the account, which does not use quota. They also appear at the bottom of the card when a task ends, without extra requests. API keys are billed by usage and have no plan; see "Usage" for their cost.

When a quota is used up, the card says which one and when it resets:

- **Within 24 hours**: the task continues by itself after the reset. You can stop it while it waits. Restarting the service does not matter.
- **Later** (usually the weekly quota): it does not continue by itself. Click "Retry" after the reset, or change the account of the bot.

## Backup accounts

<img src="../assets/en/spare-accounts.png" alt="Backup accounts in a bot's settings: the quota of the first choice is used up, the backup account is in use, and how to switch when a quota is used up">

Bots in direct mode with a Claude account can have backup accounts. When the quota of the first choice is used up, a backup account continues the conversation with the same model and thinking effort. Bots without backup accounts are not affected.

1. Add another Claude account under "Model accounts".
2. Open the bot's settings, choose a specific model, select the account under "Backup accounts" and verify it. You can add several; they are used in order.
3. Choose what happens when a quota is used up:
   - **Ask the admins in a private message** (default): all admins receive a card with the account that is used up, when it resets, how many tasks are waiting and the usage of the backup accounts. When any admin clicks "Switch to", the waiting tasks continue at once. You can also switch under "Overview" in the admin console. If nobody does, tasks wait for the reset, for up to 24 hours.
   - **Switch automatically**: the first available account in the list is used without asking, and the card of the task says so.

- **While waiting**: no requests are made with the account that is used up. New messages queue, the bot says what it is waiting for, and they are handled in order afterwards.
- **After the reset**: new threads use the first choice. Threads that switched stay with the backup account until its quota is used up.
- **All used up**: the one that resets first is awaited. After a task has used up quotas 4 times in a row it stops, and you have to click "Retry".
- **Switching by hand**: click "Switch now" in the bot's settings.
- **Commands running during a switch** end with that round, and the agent checks what was already done before it continues. One-time approvals are not kept.

> [!WARNING]
> The provider's terms may restrict rotating subscription accounts, so check them first. Team Harness does not hide that accounts are related. The conversation is sent to the account it switches to, so keep the data settings of the accounts the same.

Google accounts, API keys and this machine's own login do not support backup accounts yet. Remove backup accounts before you roll back to a version without them.

## When the model service is accessed

Team Harness does not poll the model. Without tasks, no quota is used:

| When | What is accessed | Uses quota |
|---|---|---|
| Running a task, including continuing after an interruption or a wait | The model | Yes |
| Clicking "Verify", "Change", enabling the line and similar, or running `team-harness doctor` | One question to the model | Yes, a little |
| When a task on a Google account ends, or you click "Refresh" | The plan usage of the account | No |
| Opening "Model accounts" or a bot's settings | Sign-in state, list of models | No |
| With the network line enabled, when the service starts, and when a task runs more than 10 minutes after the last check | IP and region of the current exit | No |

Restarting the service and opening "Service status" do not ask the model anything. To make sure the models work, click "Verify the models" there.

<img src="../assets/en/status-check.png" alt="Configuration checks under service status: only the configuration is listed, with buttons on the right for what can be fixed right there; the button to verify the models says that it uses a little quota">

## Manage

- **Replace an API key or sign in again**: takes effect immediately for every bot that uses the account, without a restart.
- **Change the provider**: an API key is only ever sent to the address entered when it was added. For another address, add a new account.
- **Sign out**: bots that use the account cannot run tasks until you sign in again.
- **Delete**: an account in use cannot be deleted. Change the account of the bots first, and remove it from backup accounts. Deleting also clears the credential and, for Claude and Google accounts, their conversations.

**A personal subscription is only for the owner of the account.** If several people share a bot, use an API key. See the [terms of Anthropic](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) and the [terms of Google](https://antigravity.google/terms).

## Upgrade from an old version

Existing logins and API keys become accounts by themselves; nothing has to be entered again. The first time you change the configuration, the old one is saved as `config.before-accounts.json` in the data directory. To roll back to a version without accounts later, stop the service, replace `config.json` with it and start the old version. Do not save settings in the admin console of the old version before replacing it, or the rest of the configuration is lost. Changes made after the upgrade are not kept.

<!-- English version of docs/guides/accounts.md at 6d2197c27ca2 -->
