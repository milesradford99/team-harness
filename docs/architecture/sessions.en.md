# Sessions and storage: the design

> This page connects the design of sessions and storage that is spread over the modules: how threads are kept apart, how the shared environment is layered, built and added to, where data is stored, how long it is kept, whether it can be rebuilt when lost, and what has to be backed up.
> How each part is implemented is described in [session](../modules/session.md), [executor](../modules/executor.md), [environment](../modules/environment.md) and [config](../modules/config.md) (in Chinese). The steps are in the [installation guide](../guides/install.en.md#back-up-and-restore). How the isolation is enforced and what it protects against is in [sandbox and gateway](security.en.md) and not repeated here.
> Except for [Differences between the two modes](#differences-between-the-two-modes), this page is about sandbox mode.

**Every thread has a session of its own: its own directory and conversation. Processes only exist while a task runs; between two turns, everything is on disk. What can be prepared again is deleted when its time is up, and what cannot be rebuilt stays.**

## The session model

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/model-en-dark.png">
  <img src="../assets/diagrams/model-en-light.png" width="960" alt="The session model. For the whole team, prepared by the service: rules, skills and global notes, put into every new thread; the shared environment, read-only, with changes per thread; and repository mirrors, read-only, if the group may read them. The group decides which repositories can be read. The front desk answers the main chat with a new session every day and starts threads. Group notes are in all its threads, personal notes only in turns of that person. Thread A is one piece of work. In it, the session of bot 1 has its own files, software and conversation; Mia asks for turn 1, which has Mia's access, and Leo asks for turn 2, which has Leo's access. Bot 2 has another session, with files and a conversation separate from bot 1. Thread B runs in parallel with a session of its own; the two threads cannot read each other.">
</picture>

- **Access belongs to the turn**: write access, one-time approvals and the audit belong to whoever asked for the turn (INV-03, INV-08). When someone else asks next, files and conversation stay; the risks of this are in [accepted risks](security.en.md#accepted-risks).
- **Files belong to the session**: other threads of the same group cannot read them either (INV-06). A thread has as many sessions as it has bots (INV-19).
- **The [front desk](../modules/front.md) is a session too**: after a day, or when the service version, the readable repositories or the like have changed, the next message starts a new one.

## The life of a thread

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/lifecycle-en-dark.png">
  <img src="../assets/diagrams/lifecycle-en-light.png" width="960" alt="The life of a thread. New thread: it gets a directory of its own, rules, skills and notes are put in, and the latest shared environment is chosen. Then a turn runs: one process, which ends with the turn; one turn at a time in a thread, threads side by side; after a restart of the service it continues by itself. When the turn ends the thread is idle: no process, everything is on disk. A new message starts another turn. After 7 days attachments are deleted. After 30 days it is recycled: working files and installed software are deleted, but not if code is not pushed. When used again, it gets the latest code and environment and continues the same conversation. The conversation, notes and records in the database are kept throughout and not deleted by recycling.">
</picture>

Rules the diagram does not show:

- **Preparing**: a new thread only gets the list of repositories and takes one out when needed ([D-127](../decisions/environment.md)). Readable repositories are worked out again each turn; the group and global notes put in and the chosen environment stay the same.
- **Queue**: a command is written to the database before it runs. Additions by the requester can join the running turn; those of others become a turn of their own (INV-14).
- **Continuing**: the next turn first checks the conversation record against its hash. If it was changed or lost, a new conversation starts and the service provides the content of the thread again.
- **Restarts**: a turn that continues by itself keeps its requester but not one-time approvals. After a crash it continues by itself only once.
- **The front desk does not idle and is not recycled**: when it is replaced, the old directory is deleted at once and the conversation moves to `past/`.

## Underneath a session: the shared environment

The sandbox is not shared: each turn gets a new one for its thread. What is shared is the system inside it. It works like one machine for the whole team: what is installed once is there for everyone, and whoever breaks something only affects their own thread. How to configure it is in [Shared environment](../guides/environment.en.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-en-dark.png">
  <img src="../assets/diagrams/layers-en-light.png" width="960" alt="Layers and updates of the shared environment. Threads A and B each see a complete system. Its base is the same read-only shared snapshot, stored once, with Ubuntu, Node.js and what the team installs. On top is a layer of their own. Thread A installed dig; changes and deletions stay in its layer. Thread B has no changes and does not have dig. If every thread needs it, it is added to env/setup.sh in the Harness repository with a PR, which is reviewed and then merged. The environment is then built from scratch, in isolation and without credentials; if that fails, the old one stays. New threads use the latest snapshot, and threads in progress keep theirs.">
</picture>

**A thread's layer only stores differences**

- The layers are combined with overlayfs: a file is copied to the thread's own layer before it is changed, and a deletion only leaves a mark there. The shared base does not change.
- A thread can only write to `/usr`, `/etc`, `/var`, `/opt`, `/root` and `/srv`, and `/tmp` is emptied every turn. The working directory, notes, attachments and mirrors are added separately and are not part of these layers.
- The service and the programs that set up the sandbox are always those of this machine, which a thread cannot change (INV-13).

**Built from scratch every time**

- Nothing is added to the previous snapshot, so the script is the complete description of the environment.
- When the script changes or the last snapshot is 7 days old, a new one is built in the background. A failed build is tried again after 1 hour, or at once when the script changes.
- Threads do not wait for a build and do not switch environments midway. If none is ready yet, a thread uses the system directories of this machine until it is recycled.

**Additions go through a person**

- A thread's layer cannot become the shared one directly: nobody could tell what was added, or install it again if it broke ([D-75](../decisions/environment.md)).
- Ask in a thread, and the agent changes `env/setup.sh`, tries the installation and opens a PR. A Harness repository stored on this machine has no PRs; an admin approves the push instead.
- When Team Harness updates the default script, what the team changed is kept.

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
  <img src="../assets/diagrams/storage-en-light.png" width="960" alt="Storage at a glance. All data is in ~/.team-harness, inside the VM on Mac and Windows, in three parts. The first is for the service only and not visible in the sandbox: the core data brain.db, config.json and local/, which team-harness backup includes; and the credentials and logins secrets.json, logins/, claude*/, antigravity*/, browser/ and computers/, which are not backed up, so you sign in again. The second is caches and history, not backed up: mirrors/ (read-only in the sandbox, by group), env/ (the read-only base of the sandbox), harness.git and programs/ are rebuilt by themselves; old front desk conversations in past/ for 30 days, background logs in bg/ for 7 days and the last 3 backups before updates in backups/ are gone when they expire. The third is s/<session>/, visible to its own session only and not backed up: ws/, sys/, home/ and tmp/ are recycled after 30 idle days, but not if code is not pushed; in/ and out/ are deleted after 7 idle days; cfg/, notes/ and run logs are kept.">
</picture>

- **`local/`**: the agent reads and writes it through the service, by access. Deleted projects stay for 30 more days.
- **`claude*/`, `antigravity*/`**: accounts signed in separately for direct mode. Conversations that use them are also in there and cannot be rebuilt when lost.
- **`programs/`**: programs not used for 30 days are deleted automatically.
- **Periods** count from the end of the last turn. The service checks on a schedule, so attachments are deleted up to about 1 day later and threads recycled up to about 6 hours later.
- **Not in the diagram**: `local-model/`, the small model to try out in the setup wizard, is deleted by hand. The service creates and cleans up the rest by itself.

**The database** is one SQLite file with tasks and scheduled tasks, access and approvals, audit and usage, where notes came from, and logins of the task page. Except for those logins and the current state of the service, its records are always kept. For access, audit and usage only the database counts, not the conversation record, which the agent can change (INV-05).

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

<!-- English version of docs/architecture/sessions.md at 351db9021b49 -->
