# Sessions and storage: the design

> This page connects the design of sessions and storage that is spread over the modules: how threads are kept apart, how the shared environment is layered, built and added to, where data is stored, how long it is kept, whether it can be rebuilt when lost, and what has to be backed up.
> How each part is implemented is described in [session](../modules/session.md), [executor](../modules/executor.md), [environment](../modules/environment.md) and [config](../modules/config.md) (in Chinese). The steps are in the [installation guide](../guides/install.en.md#back-up-and-restore). How the isolation is enforced and what it protects against is in [sandbox and gateway](security.en.md) and not repeated here.
> Except for [Differences between the two modes](#differences-between-the-two-modes), this page is about sandbox mode.

**A thread is a session, with its own directory and conversation. Processes only exist while a task runs; between two turns, everything is on disk. What can be prepared again is deleted when its time is up, and what cannot be rebuilt stays.**

## The session model

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/model-en-dark.png">
  <img src="../assets/diagrams/model-en-light.png" width="960" alt="Session hierarchy and sharing boundaries. Shared across groups (read-only or collected by the service): rules, skills and global notes; the read-only base of the shared environment; and repository mirrors read-only for allowed groups. A group is a Feishu group or chat, deciding readable repositories, who is listening, group notes and added instructions; the main chat is handled by the front desk, replaced daily, which hands work that changes files to threads. Inside a group, each thread is one piece of work; each bot in a thread has its own session (INV-19) with a private working directory, home, installed software, conversation and attachments that other threads in the group cannot read (INV-06). Inside a session, each command is a turn, deciding the requester, write access, one-time approvals and audit (INV-03, INV-08); personal notes appear only in the requester's turns, and a new requester keeps the files while write access switches.">
</picture>

- **The front desk is a session too**: the [front desk](../modules/front.md) handles messages in the main chat, but is replaced every day (or at once when the service version or readable repositories change), and hands work that changes files to threads of their own.
- **Multiple bots in one thread**: a thread has as many sessions as it has bots (INV-19), with separate directories and conversations.
- **Another requester in the same thread**: the working directory and conversation stay, while write access switches to the new requester; see [accepted risks](security.en.md#accepted-risks). Groups may also set [added instructions](../decisions/sessions.md).

## The life of a thread

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/lifecycle-en-dark.png">
  <img src="../assets/diagrams/lifecycle-en-light.png" width="960" alt="The life of a thread. New thread: it gets a directory of its own, rules, skills and notes are put in, and the latest shared environment is chosen. Then a turn runs: one process, which ends with the turn; one turn at a time in a thread, threads side by side; after a restart of the service it continues by itself. When the turn ends the thread is idle: no process, everything is on disk. A new message starts another turn. After 7 days attachments are deleted. After 30 days it is recycled: working files and installed software are deleted, but not if code is not pushed. When used again, it gets the latest code and environment and continues the same conversation. The conversation, notes and records in the database are kept throughout and not deleted by recycling.">
</picture>

Key rules behind the diagram:

- **Repositories on demand**: a new thread only gets the list of repositories and takes them out from mirrors when needed ([D-127](../decisions/environment.md)). Group and global notes and the chosen shared environment stay fixed for the thread; readable repositories are worked out again each turn from current access.
- **Durable queue and follow-ups**: a command is written to the database before it runs, so stopping the service does not lose it. A thread runs one turn at a time; additions by the requester can join the running turn, while those of others become a turn of their own (INV-14).
- **Process lifetime and hash check**: all processes exit when a turn ends, including local services started by the agent. The next turn checks the conversation record against the hash from the previous turn; if changed or lost, a new conversation starts and the service provides the thread history again.
- **Restarts**: an interrupted turn continues automatically with the same requester and card, without one-time approvals. After a crash it continues automatically only once.
- **Used again after recycling**: the card says so, and the agent is told its earlier files are gone. Front desk sessions skip idling and recycling: when replaced, the old directory is deleted at once and the conversation moves to `past/` for 30 days.

## Underneath a session: the shared environment

The sandbox is not shared: each turn gets a new one for its thread. What is shared is the system inside it. It works like one machine for the whole team: what is installed once is there for everyone, and whoever breaks something only affects their own thread. How to configure it is in [Shared environment](../guides/environment.en.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-en-dark.png">
  <img src="../assets/diagrams/layers-en-light.png" width="960" alt="Layers and updates of the shared environment. Threads A and B each see a complete system. Its base is the same read-only shared snapshot, stored once, with Ubuntu, Node.js and what the team installs. On top is a layer of their own. Thread A installed dig; changes and deletions stay in its layer. Thread B has no changes and does not have dig. If every thread needs it, it is added to env/setup.sh in the Harness repository with a PR, which is reviewed and then merged. The environment is then built from scratch, in isolation and without credentials; if that fails, the old one stays. New threads use the latest snapshot, and threads in progress keep theirs.">
</picture>

- **Three layers (overlayfs)**: the base (Ubuntu 24.04, a fixed Node.js version and tools the sandbox needs) and what `env/setup.sh` installs form one read-only snapshot in `env/<number>/`. Each thread adds its own writable layer in `s/<session>/sys/` (storing only differences, including `/root`). Working directory, notes, attachments and mirrors are mounted separately each turn. A thread can only write to `/usr`, `/etc`, `/var`, `/opt`, `/root` and `/srv`, and `/tmp` is emptied every turn. The service and sandbox setup always use this machine's own binaries (INV-13).
- **Rebuilt from scratch in the background**: the service syncs the Harness repository every 5 minutes and when a new thread starts. If `env/setup.sh` changes or the last snapshot is 7 days old, it installs from scratch in an isolated namespace (no credentials, public websites only), so the script stays a complete specification. Failures keep the old snapshot and retry after 1 hour; an empty file disables the shared environment. If no snapshot is ready yet, a thread uses this machine's system directories until recycled.
- **How the team adds to it and shares**: a thread's layer cannot be promoted directly because nobody could tell what changed or reinstall it if broken ([D-75](../decisions/environment.md)). When everyone needs a tool, ask the agent to update `env/setup.sh`, test the new lines in its thread and open a PR (or get an admin to approve a push for a local Harness repository). Updates to the default script keep the team's edits.

The environment only holds tools and system configuration; other shared content has its own place:

| What every thread should have | Where it goes |
|---|---|
| Command-line tools, languages, fonts, system configuration | `env/setup.sh` |
| Rules to follow and fixed procedures | `AGENTS.md` and `skills/` in the Harness repository |
| Experience and conventions | [Notes](../modules/memory.md); saying it in a thread is enough |
| Background documents | `docs/` in the Harness repository, put into every new thread |
| Databases and internal systems that need credentials | [Server-side tools](../guides/tools.en.md); credentials do not enter the environment |
| Dependencies of a project | The project's own repository, installed in the thread |

## Storage at a glance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/storage-en-dark.png">
  <img src="../assets/diagrams/storage-en-light.png" width="960" alt="Storage overview. All data is in ~/.team-harness (inside the VM on Mac and Windows), in three groups. Left, core data and secrets, invisible to the sandbox: brain.db, config.json and local/ are included in team-harness backup; secrets.json, logins/, direct account directories, browser/, computers/ and backups/ are not backed up and are re-entered on restore. Middle, rebuildable caches, not backed up: mirrors/ is group read-only in the sandbox, env/ is the read-only base, and harness.git, programs/, past/ and bg/ are rebuilt or expire. Right, s/<session>/, visible only to its own session and not backed up: ws/, sys/, home/ and tmp/ are recycled after 30 idle days (kept if code is not pushed); in/ and out/ are deleted after 7 days; cfg/, notes/, run logs, hashes and usage are kept throughout.">
</picture>

- **Visibility and housekeeping**: the service account can read and write all directories; an agent in the sandbox only sees what the diagram marks (`local/` only through the service, by access). Deleted items in `local/` stay for 30 more days; the trial `local-model/` is removed by hand; `gone/`, `t/`, `line/`, `locks/`, `direct/` and `git-ca.pem` are managed automatically. The program itself is not in the data directory.
- **Timing**: the 7-day attachment limit and 30-day recycling period count from the end of the last turn. Because the service checks on a schedule, deletion happens up to about 1 day later for attachments and 6 hours later for recycling.

### The database

`brain.db` is a single-machine SQLite file. For access, audit and usage only the database counts; the conversation record, which the agent can change, is not used (INV-05).

| Purpose | Content | Kept |
|---|---|---|
| Sessions and tasks | Threads, turns, original messages, answers and cards, waits, scheduled tasks, messages between tasks | Always |
| Access and connections | Access, approval requests, access configurations, server-side tools | Always (withdrawn access stays in the change log) |
| Audit and usage | Decisions of the gateway, tool calls, changes to access and configuration, model usage | Always |
| Notes | Where each note came from, who taught it and the set a thread uses | Always |
| Task page | Device logins, read state and pins | Logins deleted on sign-out |
| Current state | Service online state, account quota, network line state | Only the current value |

## Recycling and what stays

**Deleted**: `ws/`, `home/`, `tmp/`, `sys/` and the mark of the environment in use; old environments no longer used by any session are deleted afterwards. **Kept**: the conversation, notes, run log and all records in the database.

**Files outside git repositories are deleted without a warning** (such as reports and exported data in `ws/`). To keep them, ask the agent to send them to the thread or commit them to a repository.

A thread is **not recycled** when:

- A repository in the working directory has uncommitted or unpushed changes, or this cannot be determined (logged only; until handled it keeps disk space and pins its old environment).
- A task is running or queued, or a background task is running.
- Someone has [taken it over](../guides/install.en.md#take-over-a-session), or did so in the last 30 days.
- In direct mode, the working directory is fixed, or the thread is older than automatic recycling.

The check for unpushed code **does not recognize** four cases, which are deleted with the working directory: files ignored by `.gitignore` (such as `.env`), changes in `git stash`, commits pointed to only by a tag, and repositories more than 3 directories deep in `ws/`. Recycling moves directories to `gone/` first and deletes them slowly; the move is instant, so the thread can be used again right away.

## Backup and restore

| | Automatic backup before an update or trial | `team-harness backup` |
|---|---|---|
| Content | The database and `config.json` | The database (without task page logins), `config.json` and `local/` |
| Location | The same disk | A directory you choose |
| Purpose | Going back when an update damaged the data | A new machine or a broken disk |

Full backups are not made automatically and leave out three things: **credentials and logins** (so a leaked backup does not open every system; only names are listed and values are re-entered on restore), **rebuildable large files** (mirrors, shared environment, downloaded programs), and **conversations and working directories** (threads still work after restore by re-reading the thread, without working details; unpushed code is lost).

A restore marks unfinished tasks as interrupted and voids unused one-time approvals to avoid repeating work. Long-term access returns to its state at backup time; check it before starting.

## Differences between the two modes

The layout of directories, the queue, restarts and attachment cleanup are the same; see the diagram in [Working directory and isolation](../guides/platforms.en.md#working-directory-and-isolation). What differs:

| | Sandbox mode | Direct mode |
|---|---|---|
| Between threads | Isolation enforced by the system | Separate directories only; the agent can read and write the whole data directory (including database and credentials) |
| Conversation record | `cfg/` in the session directory | The agent's own directory (such as `~/.claude` or a separately signed-in account directory) |
| Home directory, `/tmp` | Separate per thread | Shared with this machine, not cleaned up |
| Installed software | In the thread's layer, deleted on recycling | Not cleaned up if installed on this machine; deleted on recycling if in the thread's layer |
| Shared environment | The whole system of the thread | Only its commands are borrowed, with the thread's layer on top |
| Fixed working dir / background jobs | Not supported / none | Supported (shared, no repos, not recycled) / registered [background tasks](../modules/background.md) |

For tasks on a member's computer, files and conversations stay on that computer and the periods above do not apply; see [computers](../modules/computers.md).

## Main trade-offs

| Question | Other approaches | Here | Reasons and costs |
|---|---|---|---|
| How are thread files kept apart | One shared directory, or one per person | One copy per thread | Parallel tasks do not overwrite or read each other; costs disk space, so repos are taken out on demand and share history with mirrors |
| How are tools provided | One writable team environment, or full copy per thread | One read-only base + thread diff layer | Programs run with every requester's access, so editing a shared one borrows others' access (INV-13). About 6 MB per thread vs. 2.2 GB for a full copy ([measured](../evidence.en.md#environment-and-tools)); costs putting team tools in the script and rebuilding |
| Do processes stay | Exit after idling | One process per turn | Idle threads use no memory and nothing changes files between turns; costs about 1 second per turn and local services do not outlive a turn ([D-30](../decisions/sessions.md)) |
| Where is data stored | A separate database service | Single-machine SQLite, one file | One machine and one team need no multi-server writes; zero DB maintenance and backup is copying one file. Costs no multi-machine deployment and logs grow in the same file |
| When is something deleted | By disk usage, or by hand | By idle time, rebuildable parts only | Predictable: another thread's usage will not delete yours. Costs no early cleanup before the disk fills |
| Who keeps the conversation record | The service stores another copy | The agent's own record, checked with a hash | No per-agent format conversion and no two copies drifting apart; costs that the agent can edit it, so it is never used for access or audit |

## Current limits

- **Some data only grows**: conversations, audit and usage have no time limit; mirrors do not drop old objects or get removed when a repository is disconnected.
- **Usage is not visible**: the admin console does not show how much space each part takes or which threads cannot be recycled.
- **After read access is withdrawn**: repositories already taken out and content in the conversation stay in the threads that have them.
- **No limit on running side by side**: too many threads running at the same time can use up memory.
- **Data directory path is at most 50 bytes and cannot be under `/tmp`**: the sandbox proxy uses a Unix socket whose path length is limited by the system.

<!-- English version of docs/architecture/sessions.md at 5a3ecd0e2999 -->
