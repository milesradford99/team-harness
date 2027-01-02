# Verified findings

> The outside facts the design rests on: under which conditions they were verified, what came out, what was decided because of it, and what has not been verified yet.
> Only findings that affect the design and cannot be read directly from official documentation are included. The reasons are in the [decisions](decisions/README.md) and the current state in the [module documents](modules/), both in Chinese.

## How to use this document

- **A finding only holds under the conditions stated.** After upgrading a component in the table below, or changing the platform or model, the findings concerned have to be verified again.
- **"Simulated" and "real" are kept strictly apart.** Where it says "simulated", a script played the external service. That only shows that the mechanism works, not how the real service behaves.
- **A new finding** states the conditions, the result and what was not verified; it is not included if one of the three is missing. Scripts used for verifying do not go into the repository; what is worth running permanently becomes a test.

| Component | Version verified |
|---|---|
| Claude Code | 2.1.353 (Agent SDK 0.3.353) |
| sandbox-runtime (srt) | 0.0.84 |
| Pi | 1.11.0 |
| Google Antigravity (agy) | 1.6.4 |
| OpenCLI | 2.2.0 |
| Node.js | 22.23, 26.15.1 |
| systemd | 249, 259 |
| Lima, QEMU | 2.3.2, 8.2.2 (software emulation) and 11.2.0 (Windows) |

## Sandbox and gateway

- **The whole Claude Code process can run in the sandbox, with asking per command turned off inside it.** Each command takes about 0.26 seconds longer. File tools, hooks and MCP are all bound by the same boundary.
- **Credentials can only be injected into request headers.** The mask mode of srt also puts the real credential into request bodies. If the upstream echoes the authentication header in its response, the credential still leaks, so this has to be checked when connecting a system.
- **The request callback of srt carries no session identity.** Every session needs its own runner process, and which session a request belongs to is decided by the channel between the service and that process (INV-07). A runner process takes about 74 MB. The first request takes 0.39 to 0.56 seconds, compared with 0.14 seconds for direct access.
- **To isolate directories, deny reading the parent and then open the subdirectories one by one.** The other way round, with the parent opened first, writable subdirectories become read-only.
- **The runner process must not use the working directory as its current directory.** srt makes `.git/config` and `.git/hooks` under the current directory read-only, so from the second turn on the repository can neither change its configuration nor be deleted.
- **If the service exits abnormally, orphan processes remain.** The runner process cleans up the whole process group when the channel breaks; nothing was left after 3 seconds.
- **git only shows 403 and not the reason for the refusal.** The reason has to reach the agent through a hook that runs after the tool call.
- **Opening everything and then excluding some always leaves gaps.** On paper, 15 of 33 rewritten addresses got through. After switching to a list of allowed addresses only, all 35 attacks were refused and all 6 normal requests passed.
- **Reading complete request bodies costs too much.** Uploading 200 MB took 719 MB of memory, so requests are forwarded as streams. The largest model request seen in a long session was 2.7 MB.
- **HTTPS upstreams and company certificates both work**; company certificates are provided through `NODE_EXTRA_CA_CERTS`.
- **What works in the sandbox and what does not.** Browsers, PostgreSQL and Redis over TCP on the same machine, and `kubectl` work; a browser needs the certificate installed in its own certificate store and the proxy password entered separately. Unix sockets, WebSocket, direct TCP, Docker, `dig` and `ping` do not work. Services with mutual TLS or pinned certificates cannot be reached through the gateway.
- **Not verified**: Git LFS, and real GitLab and GitHub Enterprise servers.

## Access

- **Deriving access from relations can express all the rules.** All 47 cases worked through gave the expected result. With 200 people, 50 groups and 2,000 repositories, a decision takes about 0.1 milliseconds, so no separate authorization service is needed.
- **Access per person does not hold in direct mode.** Someone without access can still push code through an agent in direct mode.
- **A shared working directory can be used to borrow access.** Someone without write access planted a command in `.git/config`, and it pushed as soon as someone with access looked at the status. The service therefore never reads git configuration that an agent can change outside the sandbox.

## Agents and sessions

- **Subagents work out of the box and run in the background by default.** The main agent returns a result first; ending at that point loses the output of the background work. A turn has to wait until the whole call ends (INV-09).
- **The "teams" feature for several agents working together is not in the SDK.** Whether sessions can see each other depends on whether they share a configuration directory, so every session uses its own.
- **Resuming the same session twice at once silently loses a turn**, so commands in the same thread have to queue.
- **Agents can rewrite transcripts**, so usage is read from the model relay and not from the transcript.
- **Claude Code and Pi both accept messages while running** and report when they have read them. A background command that never ends keeps the whole turn from ending and has to be run by the service instead.
- **System prompt and rule files**: with the SDK, the Claude Code preset has to be chosen explicitly; `AGENTS.md` is not loaded automatically and has to be imported by `CLAUDE.md`.
- **The ACP mode of Antigravity works** (with the Google service simulated). Tools have to be restricted with a hook that denies them, because the tool list cannot stop MCP servers of the machine. On 429 or 503 it retries by itself for more than 70 seconds. Writing credentials to a chosen directory relies on `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, a switch that is not in the official documentation and has to be checked on every upgrade.
- **Not verified**: how subagents and long compacted conversations behave after switching accounts; Antigravity with a real account.

## Models and quota

- **Models other than Claude can do the work, but the system has to back them up.** The real deepseek-v4.1-flash completed steps 1 to 4 of the acceptance script three times out of three. It also got through the whole script of nine steps, the ninth only after a contradictory question in it was corrected. The cache hit rate was 87% to 90%, and the relay's accounting matched the SDK token for token. It once answered "noted" without having recorded anything and once named the wrong author, so the service fills in source and author. Only this one model was tried.
- **Only subscriptions give a clear signal when the quota is used up** (with the account service simulated). A Claude subscription reports separately which quota is used up and when it returns; an API key that is rate-limited only gets a 429; Antigravity only gives a line of text. The quota used can be queried within 0.5 seconds for both Claude Code and Antigravity without costing a model request, but the interfaces are not in the official documentation.
- **A conversation can continue after switching accounts** (with the model service simulated). After copying the session file and the directory of the same name, tasks, thinking and results are all kept. If the new account rejects the original thinking signature, Claude Code removes that part and retries. Long outputs referred to in the conversation still point to the directory of the original account, so that directory has to be kept.
- **The context window can be adjusted for all three agents.** For the same generation of model, the default depends on whether remote switches can be fetched: in the sandbox they cannot, and the default would change from 400,000 to 1,000,000, so it has to be set explicitly. A session above the limit is only compacted at the second message after the setting. The variable used for Antigravity is not in the official documentation.
- **Output is not the main cost of a session.** Priced over about 70 real sessions: new content 40%, rereading the conversation 27%, output 20%, writing the cache again after an hour or more 4%. Keeping the cache alive automatically and compacting earlier would each save about 1%, which is not worth another mechanism.
- **Writing the cache again is concentrated in a few long conversations.** Of 283 rounds that continued an existing one in 52 tasks, 14 were longer than 200,000 tokens and had been idle for over an hour. They wrote 3.86 million tokens again, about 4.3% of the cost of these tasks. Half of them were started by someone speaking in the thread. The total usage of a round does not tell how long the conversation is, because it adds up every request in the round.
- **Adding or removing one tool that is loaded by default rebuilds the whole cache**; changing only the system prompt or a tool description does not affect existing sessions. If the system prompt contains paths of the session, different tasks cannot share the cache. After removing them, the cache read by a second task rose from 7,808 to 11,059 tokens.
- **Most of the context comes from the agent itself.** An empty task went from 23,752 to 18,975 tokens by turning off unused tools and skills one by one; turning off all built-in skills at once added about 4,600 instead. Turning off the subagent tool breaks the skill that simplifies code.
- **Tool descriptions take up a lot of room.** 50 MCP tools add about 27,700 characters to every request, so server-side tools are only listed and are called with a command.
- **A Chinese character is about 1.2 tokens, an English character about 0.35** (claude-opus-5-6, 207 real requests). The same prompt differs by less than 4% between Chinese and English.
- **Not verified**: the quota of a real account actually running out, what the real service says when it rejects the thinking signature of another account, and the tokenizers of other vendors' models.

## Environment and tools

- **A shared snapshot plus a writable layer for each thread needs no administrator rights.** Starting takes 0.02 seconds longer, and each thread takes 6 MB, compared with 2,229 MB for a copy each. With 100 layers, starting takes 0.80 seconds.
- **One shared writable directory does not work.** Installing dependencies at the same time breaks both, and replacing a common program can borrow the access of the next person.
- **Repositories are cloned from a mirror on the machine that they share.** One takes about 36 milliseconds; 50 repositories add less than 1 second after the first mirror; fetching a 200 MB repository for the first time takes about 29 seconds (from a remote simulated on the machine).
- **The space goes to the checked-out files, not the history.** With shared clones of 27 repositories, each thread takes 453 MB, of which `.git` is about 7 MB. Searching all 27 in the object store without checking them out takes about 1.2 seconds, and searching the checked-out files about 0.5 seconds (measured once each, ext4).
- **Without new commits, updating a mirror transfers about 7 KB.** One round over 27 GitHub repositories takes about 200 KB in total, and about 14 seconds with 6 at a time. More branches and tags take more: 16 KB with 119 of them. Only repositories in use are updated, so an idle service transfers nothing.
- **The agent should stay on the machine, with its commands passed into the shared environment.** Passing one on takes about 14 milliseconds. If the whole agent moved into the environment, `sudo`, MCP servers with absolute paths and hooks would all stop working.
- **Clearing the desktop variables alone does not prevent pop-ups.** `xdg-open` recognizes the desktop again through the session bus, so `XDG_CURRENT_DESKTOP=X-Generic` has to be set as well.
- **To create another sandbox inside the environment, use `pivot_root` and not `chroot`**, which the kernel refuses.
- **Setting the proxy environment variables alone does not bind an agent in direct mode.** `NO_PROXY` in the user's settings overrides them, so they have to be passed through `--settings`, in both upper and lower case.
- **OpenCLI can run without its install script.** 98 public query commands for 21 websites each succeeded at least once. Between neighboring versions a command has changed from reading to writing, so the version has to be pinned and checked by a person.
- **Sharing one browser tab makes calls interfere with each other.** With four commands at once, 9 of 12 failed. With a separate tab per call, 11 of 12 succeeded, and 16 simultaneous requests all completed.
- **There is no published basis for the rate limits of websites**; the current numbers come from public recommendations of similar tools.
- **Official command lines of vendors can run in the tool sandbox.** With made-up credentials, all five reached the real service and got an answer that authentication failed. No data was queried with a real account.
- **Signing in to authorize**: Notion, Linear and Sentry support connecting without registering an app first; Slack does not. Only the metadata published by the services was checked.
- **Not verified**: website commands after signing in with a real account; pop-ups under KDE and Wayland; real ISP exits and IPv6 lines.

## Background tasks and web services

- **For a process to outlive a restart of the service, it has to be handed to a systemd user service.** A child process that is only detached from its parent is removed together with the service. systemd handles timeouts, stopping and exit codes, and this also works while the service is away; versions 249 and 259 gave the same results.
- **`systemd-run` expands `$` in arguments, and `Environment=` can be viewed.** Commands have to be written to a file and run from there, and credentials must not go into the environment configuration.
- **When the machine shuts down normally, the exit record cannot be told apart from the web service ending by itself.** Check whether the system state is `stopping`; otherwise the web service is not restored after a reboot.
- **Web services in the sandbox can be kept running.** The program that forwards to them has to start before the restrictions take effect. After a crash they are back in about 1.5 seconds at the same address. A web service cannot share the writable layer of a thread: mounting the same layer twice has undefined results, and the web service does not see later changes.
- **Every web service needs its own port.** On the same port as the task page, a page of the web service could read the sign-in key of the task page and act as that person. Cookies do not distinguish ports, so the entry has to remove its own sign-in information first and block modifying requests across web services by their origin.
- **Withdrawing access takes effect at once**: every request checks access again, and the task does not have to restart.
- **Not verified**: real development servers such as Vite and Next.js; systemd below 249; phones.

## Chat apps and code platforms

- **Feishu requires events to be acknowledged within 3 seconds**, so they are acknowledged first and handled afterwards. The long connection does not read `HTTPS_PROXY`; the proxy has to be passed in explicitly.
- **Only one program can receive the messages of a Feishu app.** If two are connected at the same time, the messages are split between them.
- **In a real tenant**, messages arrive in 0.6 to 1.3 seconds, and streaming cards, approvals in private chats and reminders all worked. A change with an approval went from 6 messages to one card plus one reminder, and all 84 API calls succeeded.
- **The first line of a real model's answer often contains a path.** Requiring a different format increases the number of requests, so the service handles it when displaying the answer and does not change the agent.
- **The results of GitHub checks need interpreting.** An account without enough quota has the same state as a failed check, and only the explanation tells them apart. A check replaced by a newer one leaves a canceled run and should not count as a failure. Right after a push it is not yet known whether there is a conflict. A query without changes returns 304.
- **Links that open a filled-in GitHub issue have a length limit.** With the title and body in the address, 6,000 characters worked and 7,500 returned 500. An encoded Chinese character takes 9, so long reports are shortened in the link and the full text is copied separately. Tested without signing in; the form after signing in is not verified.
- **Who pushed can be determined from local records.** An ordinary push, a push from a worktree and a push to a branch with another name all leave a record; pushing by URL, or pushing a new branch from a shallow clone of a single branch, does not. Only checking out someone else's branch is not misjudged.
- **Not verified**: many people at once, rate limiting by Feishu, streaming updates for more than 10 minutes, and large repositories with many pages of checks.

## Team knowledge

- **Showing who a note belongs to by folder is more reliable than by field.** When a real model had to write a line with this information, both of 2 were wrong. With three folders, personal, group and global, all 6 were right, and turning notes into rules worked as well.
- **Turning off a note only affects new threads**, and it is not a means of keeping secrets.
- **When the service reads or writes an agent's directory it must not follow links**, because an agent could otherwise make the service overwrite its own data (INV-01).
- **Not verified**: whether the right notes are chosen when there are very many, and how far a wrong note reaches.

## Installation and virtual machines

Unless stated otherwise, these are results from real machines: an Apple M1 Pro with 32 GB of memory and macOS 26, and a Ryzen 5 5600X with 32 GB of memory and Windows 11.

- **One configuration gives the same service on all three systems.** On the Mac the virtual machine took 49 seconds and the service 19 seconds; on Windows, downloading through a proxy, 775 and 303 seconds. Nothing had to be done by hand.
- **After ending the virtual machine by force 10 times, the database was intact every time**, and no confirmed write was lost. This only ended the process, which is not the same as losing power.
- **Memory used by heavy tasks is not returned.** On the Mac it rose from about 1 GB to 4.1 GB, on Windows from 1.6 GB to 4.5 GB, and did not fall within 3 minutes, so the virtual machine is restarted when idle. On a Mac use `top`; the value shown by `ps` goes beyond the limit of the virtual machine.
- **How Lima behaves**: it reports a successful start even if the setup script failed, so this has to be checked separately. According to its source code, port forwarding rules are only read at startup, and its own start at boot limits the network speed. On Windows `limactl stop` cannot stop a virtual machine started from another window, which has to be shut down from the inside.
- **QEMU has to be 11.1.1 or later.** With earlier versions, according to the source code, Lima on Windows uses the processor model `qemu64`, on which Claude Code crashes with an illegal instruction (reproduced on Linux).
- **The virtual network has an IPv6 address that leads to the host.** Blocking only IPv4 misses `fec0::/64`, so the firewall has to handle both (the rules were verified with the real `nftables` in an isolated network on Linux).
- **Two mechanisms that set the time make the clock jump back and forth.** With the host's clock 23 seconds off, it was changed 68 times in 12 minutes, so only the one of Lima is kept.
- **One timeout can be the sum of several unrelated causes.** The Agent SDK reads Node's diagnostic report every turn, which looks up the domain of each connection one by one; the virtual addresses given out by a VPN have no domain; and mDNS, enabled in the virtual machine, made every lookup wait 10 seconds or more. As a result the service stood still for about 40 seconds and all requests to Feishu timed out, while the network itself was fine. When a whole process stands still, look for synchronous system calls first.
- **Scheduled tasks of Windows always have full administrator rights under an administrator account.** Setting them to the limited level has no effect, so the program has to lower its own rights.
- **Small local models are only suitable for trying things out.** The chat template of Qwen3.5-4B does not accept system messages in the middle, so it is combined with Pi and not with Claude Code.
- **Not verified**: running for several days, computers with 8 GB of memory, sudden loss of power, Windows on ARM, and Chinese user names.

## Engineering

- **Tests are slow because of waiting, starting processes again and again, and queuing, not because of the number of assertions.** The full tests went from 743 to 228 seconds and from about 20 GB written to disk to 0.9 GB (the number running at once also rose from 4 to 8). This was done by moving decision logic down into unit tests, keeping data on a memory disk and reusing dependencies through hard links.
- **Too much running at once brings occasional failures.** With 16 files at the same time, 5 of 8 runs failed; with 8, all passed (one run).
- **Only breaking the code shows whether a test works.** Of 47 decisions broken at random, the quick tests at first found 17, and 9 were found by no test at all. After additions the quick tests found 41 and none were missed. This only says something about these places and not about the share in the whole repository.
- **Code that is covered is not necessarily protected.** Some tests ran the branch in question without asserting its result, which only showed when the code was broken.

<!-- English version of docs/evidence.md at d6b5e2ccb7d0 -->
