# Sessions and storage: the design

> This page connects the design of sessions and storage that is spread over the modules: how threads are kept apart, how the shared environment is layered, built and added to, where data is stored, how long it is kept, whether it can be rebuilt when lost, and what has to be backed up.
> How each part is implemented is described in [session](../modules/session.md), [executor](../modules/executor.md), [environment](../modules/environment.md) and [config](../modules/config.md) (in Chinese). The steps are in the [installation guide](../guides/install.en.md#back-up-and-restore). How the isolation is enforced and what it protects against is in [sandbox and gateway](security.en.md) and not repeated here.
> Except for [Differences between the two modes](#differences-between-the-two-modes), this page is about sandbox mode.

**A thread is a session, with its own directory and conversation. Processes only exist while a task runs; between two turns, everything is on disk. What can be prepared again is deleted when its time is up, and what cannot be rebuilt stays.**

## The session model

| Level | What it is | What is decided here |
|---|---|---|
| Group | A Feishu group or private chat, which exists for a long time | Which repositories can be read, who is listening, the group's notes and [added instructions](../decisions/sessions.md) |
| Thread | One piece of work | Where a task begins and ends |
| Session | The conversation and directory of one bot in one thread | The conversation, the working directory, installed software. A thread has as many sessions as it has bots (INV-19) |
| Turn | A session carrying out one command | The requester, write access, one-time approvals and who the audit names (INV-03, INV-08) |

Messages in the main chat are handled by the [front desk](../modules/front.md). It is a session too, but is replaced every day, and hands work that changes something to threads of their own.

| Content | Shared by |
|---|---|
| Team rules, skills and global notes | All groups; read-only or collected by the service |
| The shared environment | All threads share one read-only base, and each stores its own changes |
| Mirrors of repositories | Groups that can read the repository, read-only; the copies taken out are separate |
| Group notes | Threads of the same group |
| Conversation, working directory, home directory, installed software, attachments | Nobody; other threads of the same group cannot read them either (INV-06) |
| Personal notes | Only present in turns that person started |

When someone else starts a task in the same thread, the working directory and the conversation stay, and write access becomes that of the new requester. The risk this brings is described in the [accepted risks](security.en.md#accepted-risks).

## The life of a thread

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/lifecycle-en-dark.png">
  <img src="../assets/diagrams/lifecycle-en-light.png" width="960" alt="The life of a thread. New thread: it gets a directory of its own, rules, skills and notes are put in, and the latest shared environment is chosen. Then a turn runs: one process, which ends with the turn; one turn at a time in a thread, threads side by side; after a restart of the service it continues by itself. When the turn ends the thread is idle: no process, everything is on disk. A new message starts another turn. After 7 days attachments are deleted. After 30 days it is recycled: working files and installed software are deleted, but not if code is not pushed. When used again, it gets the latest code and environment and continues the same conversation. The conversation, notes and records in the database are kept throughout and not deleted by recycling.">
</picture>

1. **Creation**: the first command creates the session directory, puts in team rules, skills, notes and the list of repositories, and records which shared environment is used. The group and global notes put in and the environment stay the same for the whole thread; the readable repositories are worked out again every turn from current access. Repositories are not unpacked in advance but taken out when needed ([D-127](../decisions/environment.md)).
2. **Queue**: a command is written to the database before it runs, so it is not lost when the service stops. A thread runs one turn at a time. Additions by the requester can be given to the running turn; those of others become a turn of their own (INV-14). Threads do not wait for each other.
3. **Run**: the service takes the lock of the thread, starts a process and resumes the earlier conversation from its record. All processes end with the turn, including local services the agent started.
4. **Continue**: the record of the conversation is compared with the hash noted at the end of the last turn. If its earlier content was changed or it is lost, it is no longer used. A new conversation starts, and the service provides what was said in the thread again.
5. **Restart**: an interrupted turn continues by itself with the same requester and card, without one-time approvals. After a crash of the service it continues by itself only once.
6. **Idle**: there is no process and no memory is used. After 7 days without a new turn, attachments received and sent are deleted.
7. **Recycling**: after 30 days without a new turn, what can be prepared again is deleted.
8. **Used again**: the thread gets the latest code and environment and continues the same conversation. The card says so, and the agent is told that its earlier files are gone.

Sessions of the front desk skip steps 6 to 8. They are replaced after a day, or when something such as the version of the service or the readable repositories changes. The old directory is deleted at once, and the conversation is moved to `past/` and deleted after 30 days.

## Underneath a session: the shared environment

The sandbox is not shared: each turn gets a new one for its thread. What is shared is the system inside it. It works like one machine for the whole team: what is installed once is there for everyone, and whoever breaks something only affects their own thread. How to configure it is in [Shared environment](../guides/environment.en.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/layers-en-dark.png">
  <img src="../assets/diagrams/layers-en-light.png" width="960" alt="Layers and updates of the shared environment. Threads A and B each see a complete system. Its base is the same read-only shared snapshot, stored once, with Ubuntu, Node.js and what the team installs. On top is a layer of their own. Thread A installed dig; changes and deletions stay in its layer. Thread B has no changes and does not have dig. If every thread needs it, it is added to env/setup.sh in the Harness repository with a PR, which is reviewed and then merged. The environment is then built from scratch, in isolation and without credentials; if that fails, the old one stays. New threads use the latest snapshot, and threads in progress keep theirs.">
</picture>

### Layers

A thread sees several layers stacked on each other, from bottom to top:

| Layer | Content | Who can change it | Stored in |
|---|---|---|---|
| Base | The Ubuntu 24.04 base package, a fixed version of Node.js and a few tools the sandbox needs | Comes with updates of Team Harness | `env/<number>/` |
| Team | Tools and system configuration installed by `env/setup.sh` | The team, by merging the script | The same place; together with the base it is one read-only snapshot |
| Thread | What this thread installed, changed and deleted, including the home directory `/root` | The agent in the thread | `s/<session>/sys/` |
| Put in every turn | Working directory, notes, attachments, mirrors the group can read, the agent program | As listed for the [session directory](#the-session-directory) | Their own places, not in the layers above |

The first three are stacked with overlayfs of Linux, which needs no administrator rights. Reading a file gives the topmost copy. Changing one first copies it to the thread's layer. Deleting one leaves a mark there, and the file in the base remains. A new thread therefore does not copy the whole system, and its layer only stores the differences.

A thread can only write to `/usr`, `/etc`, `/var`, `/opt`, `/root` and `/srv`; `/tmp` is emptied every turn. Programs changed by a thread only run in the sandbox. The service and the programs that set up the sandbox always use those of this machine (INV-13).

### Build

1. **Noticing a change**: the service syncs the Harness repository every 5 minutes and when a new thread starts. If `env/setup.sh` or the platform's own steps changed, or the last build is 7 days old, it builds again in the background. Without this file in the repository the default script is used, and an empty file disables the shared environment.
2. **Installing in isolation**: a separate process runs the script as root in a fresh Ubuntu. This root only counts in its own namespace. It sees no files of this machine, has no credentials and can only reach public websites.
3. **Switching**: only a complete build becomes the new one, and files identical to the previous one are stored once. If it fails, the previous one stays in use. It is tried again after 1 hour, or at once when the script changes.

Every build starts from scratch and does not add to the previous one. The script is therefore a complete description of the environment, and a tool removed from the script also disappears from the environment.

Threads do not wait for a build. A thread takes the latest one when it first starts and keeps it, so that tools do not change version halfway through the work. When used again after recycling, it gets the latest. If none is ready yet, the thread uses the system directories of this machine, and this does not change until it is recycled.

### How the team adds to it and shares

1. Install something in a thread. It can be used at once and only affects that thread.
2. If every thread needs it, ask the agent in the thread to add it to the shared environment. A skill that comes with the platform explains the format and limits of the script. The agent changes `env/setup.sh`, first tries the new lines in its own thread, then opens a PR.
3. Someone reviews and merges it. The script will take effect in everyone's tasks, so it is not merged automatically. A Harness repository stored on this machine has no PRs; an admin approves the push instead.
4. The service builds again, and new threads have it from then on.

The layer of a thread cannot be made the shared one directly: nobody could tell what was added to it, and it could not be installed again if it broke ([D-75](../decisions/environment.md)). When an update of Team Harness brings a new default script, its changes are merged into the team's script, and what the team changed is kept.

The environment only holds tools and system configuration. Other content has its own place:

| What every thread should have | Where it goes |
|---|---|
| Command-line tools, languages, fonts, system configuration | `env/setup.sh` |
| Rules to follow and fixed procedures | `AGENTS.md` and `skills/` in the Harness repository |
| Experience and conventions | [Notes](../modules/memory.md); saying it in a thread is enough |
| Background documents | `docs/` in the Harness repository, put into every new thread |
| Databases and internal systems that need credentials | [Server-side tools](../guides/tools.en.md); the credentials do not enter the environment |
| Dependencies of a project | The project's own repository, installed in the thread |

## Storage at a glance

All data is in one directory, `~/.team-harness` by default; on a Mac or Windows it is inside the virtual machine. The system account of the service can read and write all of it. "Agent" in the tables means the agent in the sandbox. "Full backup" means `team-harness backup`.

### The data directory

| Location | Content | Agent | Kept | If lost | Full backup |
|---|---|---|---|---|---|
| `brain.db` | The [database](#the-database) | Not visible | Always | Cannot be rebuilt | Included, except logins to the task page |
| `config.json` | Accounts, models, channels and other configuration, without credentials | Not visible | Always | Configure again | Included |
| `local/` | Local projects, and the Harness repository if it is stored on this machine | Reads and writes through the service, by access | 30 more days after deletion | Cannot be rebuilt | Included |
| `secrets.json`, `logins/` | Credentials and login authorizations | Not visible | Always | Enter them or sign in again | Not included; only the names of credentials are listed |
| `claude*/`, `antigravity*/` | Accounts signed in to separately, for direct mode, with the conversations that used them | Not visible | Always | Sign in again; conversations cannot be rebuilt | Not included |
| `browser/` | The browser of server-side tools and its website logins | Not visible | Until the browser is uninstalled | Sign in again | Not included |
| `computers/` | The identity of the entry for members' computers | Not visible | Always | Members pair again | Not included |
| `s/<session>/` | The [session directory](#the-session-directory) | Only its own | See below | See below | Not included |
| `past/` | Earlier conversations of the front desk, for the admin console | Not visible | 30 days | Cannot be rebuilt | Not included |
| `mirrors/` | Mirrors of business repositories | Those its group can read, read-only | Always | Fetched again when needed | Not included |
| `harness.git` | A copy of the remote Harness repository | Not visible | Always | Fetched again automatically | Not included |
| `env/` | Versions of the shared environment and its base packages | As its own system, with a read-only base | Old versions are deleted when no session uses them | Built again automatically | Not included |
| `programs/`, `local-model/` | Programs of server-side tools; the small model to try in the setup wizard | Not visible | Programs are deleted after 30 days without use, the model by hand | Download again | Not included |
| `bg/` | Commands and logs of background tasks, direct mode only | Not visible | 7 days after the end | Cannot be rebuilt | Not included |
| `backups/` | Automatic backups before updates | Not visible | The latest 3, plus one of the version before a trial while it lasts | Cannot be rebuilt | Not included |

The others, `gone/` (being deleted), `t/`, `line/`, `locks/`, `direct/` and `git-ca.pem`, are created and cleaned up by the service and need no attention. The program itself is not in the data directory.

### The session directory

| Location | Content | Agent | Kept | If lost |
|---|---|---|---|---|
| `ws/` | The working directory: rules, skills, repositories taken out, files produced | Reads and writes; rules and skills read-only | Recycled after 30 days | What was pushed is taken out again; the rest cannot be rebuilt |
| `home/`, `tmp/` | Temporary files, and the home directory if the shared environment is not used | Reads and writes | Recycled after 30 days | Install again |
| `sys/` | The [thread's layer](#layers): installed software, home directory, caches of dependencies and so on | Changes it through its own system | Recycled after 30 days | Install again |
| `cfg/` | The agent's configuration and the record of the conversation | Reads and writes | Always | Cannot be rebuilt; the thread is read again instead |
| `notes/` | Notes | Reads and writes | Always | Those already collected are in the Harness repository |
| `in/`, `out/` | Attachments received and sent | Reads those received, writes those to send | 7 days | Send them again from Feishu |
| Other files | The hash of the record, process state, run log, usage and so on | Not visible, except commands of the platform | Always | Most are produced again |

The time counts from the end of the last turn. The service checks at intervals, so deletion comes a little later: up to about 1 day for attachments and about 6 hours for recycling.

### The database

| Purpose | Content | Kept |
|---|---|---|
| Sessions and tasks | Threads, turns, original messages, answers and cards, waits, scheduled tasks, messages between tasks | Always |
| Access and connections | Access, approval requests, access configurations, server-side tools | Always; withdrawn access only stays in the record of changes |
| Audit and usage | Decisions of the gateway, tool calls, changes to access and configuration, model usage | Always |
| Notes | Where each note came from and who taught it, and the set a thread uses | Always |
| Task page | Logins of devices, what was read and pinned | Logins are deleted when signing out |
| Current state | Whether the service is online, quota of accounts, state of the network line | Only the current value |

For access, audit and usage only the database counts. The record of the conversation, which the agent can change, is not used (INV-05).

## Recycling and what stays

**Deleted**: `ws/`, `home/`, `tmp/`, `sys/` and the mark of the environment in use. Old environments that no session uses any more are deleted afterwards. **Kept**: the conversation, notes, run log and all records in the database.

**Files outside git repositories are deleted without a warning**, such as reports and exported data in `ws/`. To keep them, ask the agent to send them to the thread or commit them to a repository.

A thread is not recycled in these cases:

- A repository in the working directory has changes that are not committed or not pushed, or this cannot be determined. Such threads are only written to the service log. Until someone deals with them they keep using disk space, and the old environment they use cannot be deleted either.
- A task is running or queued, or a background task is running.
- Someone has [taken it over](../guides/install.en.md#take-over-a-session), or did so in the last 30 days.
- In direct mode, the working directory is fixed, or the thread is older than automatic recycling.

The check for code that was not pushed **does not recognize** the following, which is deleted with the working directory:

- Files ignored by `.gitignore`, such as `.env`
- Changes put aside with `git stash`
- Commits that only a tag points to
- Repositories more than 3 directories deep in `ws/`

Recycling first moves the directories to `gone/` and then deletes them slowly. The move is instant, so the thread can be used again right away, and an interrupted deletion continues next time.

## Backup and restore

| | Automatic backup before an update or trial | `team-harness backup` |
|---|---|---|
| Content | The database and `config.json` | The database (without logins to the task page), `config.json` and `local/` |
| Location | The same disk | A directory you choose |
| Purpose | Going back when an update damaged the data | A new machine or a broken disk |

Full backups are not made automatically. Three kinds of content are left out:

- **Credentials and logins**: a leaked backup would otherwise open every system. They are entered again after a restore.
- **What can be rebuilt**: mirrors, the shared environment and downloaded programs are large and are prepared again automatically.
- **Conversations and working directories**: earlier threads can still be used after a restore. The agent reads the thread again but no longer remembers the details of its work, and code that was not pushed is lost.

A restore marks unfinished tasks as interrupted and voids unused one-time approvals, so that nothing already done after the backup is done twice. Long-term access returns to its state at the time of the backup; check it before you start.

## Differences between the two modes

The layout of directories, the queue, restarts and the cleanup of attachments are the same. What differs:

| | Sandbox mode | Direct mode |
|---|---|---|
| Between threads | Isolation is enforced by the system | Each merely uses its own directory; an agent is able to read and write the whole data directory, including the database and credentials |
| Record of the conversation | `cfg/` in the session directory | The agent's own directory: that of this machine (such as `~/.claude`), or that of the account signed in to separately |
| Home directory, `/tmp` | Separate for each thread | Shared with this machine and not cleaned up |
| Installed software | In the thread's own layer, deleted by recycling | Not cleaned up if installed on this machine; deleted by recycling if installed only for the thread |
| Shared environment | The whole system of the thread | Only its commands are borrowed, also with the thread's own layer on top |
| Fixed working directory | Not supported | Supported; shared by all threads, no repositories are put in, not recycled |
| Programs that run on after a turn | None | Registered [background tasks](../modules/background.md) |

[Working directory and isolation](../guides/platforms.en.md#working-directory-and-isolation) shows this in a diagram. For tasks on a member's computer, files and conversations stay on that computer and the periods above do not apply; see [computers](../modules/computers.md).

## Main trade-offs

| Question | Other approaches | Here | Reasons and costs |
|---|---|---|---|
| How are the files of threads kept apart | One shared directory, or one per person | Each thread has its own copy | Tasks that run side by side do not overwrite each other and cannot read each other's content. The cost is disk space, so repositories are only taken out when needed and share their history with the mirror |
| How are tools provided | One writable environment for the team, or a full copy per thread | One read-only base, with changes stored separately | Programs run with the access of every requester, so being able to change a shared one would mean borrowing the access of others (INV-13). A thread takes about 6 MB more, a full copy about 2.2 GB ([measured](../evidence.en.md#environment-and-tools)). The cost is that tools for the whole team have to be written into the script and built |
| Do processes stay | Exit after the thread has been quiet for a while | One process per turn | Idle threads use no memory, and no program changes files between turns. The cost is about 1 more second per turn, and local services do not outlive a turn ([D-30](../decisions/sessions.md)) |
| Where is data stored | A separate database service | SQLite on one machine, in one file | With one machine and one team, no other servers write at the same time. There is no database to maintain, and a backup is a copy of one file. The cost is that it cannot run on several machines, and logs grow in the same file as business data |
| When is something deleted | By disk usage, or by hand | By idle time, and only what can be prepared again | The rule is predictable: nothing of yours is deleted because another thread uses a lot. The cost is that nothing is cleaned up early when the disk fills |
| Who keeps the record of the conversation | The service stores another copy | The agent's own record, checked with a hash | No conversion for each kind of agent, and no two copies that differ. The cost is that the agent can change it, so it is no basis for access or audit |

## Current limits

- **Some data only grows**: conversations, audit and usage have no time limit. Mirrors do not drop old objects and are not deleted when a repository is disconnected.
- **Usage is not visible**: the admin console does not show how much space each part takes or which threads cannot be recycled.
- **After read access is withdrawn**: repositories already taken out and content in the conversation stay in the threads that have them.
- **No limit on running side by side**: too many threads running at the same time can use up the memory.
- **The path of the data directory has at most 50 bytes and cannot be under `/tmp`**: the proxy of the sandbox uses a Unix socket, and the system limits how long its path can be.

<!-- English version of docs/architecture/sessions.md at 7d4840273ad8 -->
