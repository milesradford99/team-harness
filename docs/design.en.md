# Design principles

> Why Team Harness is the way it is: what each principle says, the reasons for it, what it rules out, and under which conditions it should be reconsidered.
> The structure of the system is in the [architecture](architecture/README.en.md), the rules that always have to hold in the [invariants](architecture/invariants.en.md), and each single conclusion in the [decision table](decisions/README.md) (in Chinese).

**A principle only means something if it is enforced.** Every principle therefore ends with two lines: "Decisions" lists the decisions it governs, and "Guaranteed by" lists the invariants, tests or checks that fail when it is broken. Where it says "review", a program cannot judge it and the reviewer is responsible. `npm run check` verifies both lines in the Chinese version: every decision belongs to at least one principle, and every invariant and file named exists.

## 1. Product

### P-01 The team shares one agent

A team uses one service, one body of knowledge and one set of permissions. QA and product people outside engineering are core users too.

When everyone keeps their own agent, experience does not add up and the team has no common expectation of it. Once it is shared, using it and improving it help each other. The hard part that follows is identity and access, which is what this system focuses on. It is meant for 5 to 50 people, one machine and one service process. It is not a multi-tenant cloud service, and so does not carry the complexity of one.

**Decisions**: D-01
**Guaranteed by**: `test/scenarios/acceptance.test.ts`, review

### P-02 People give tasks and do not manage sessions

In groups and private chats a front desk receives people: what it can answer it answers directly, and work that needs doing becomes a separate task. One request has one card that keeps updating, with the progress, the approvals and the result in it.

If one chat were one session, a long task would block the whole chat, unrelated matters would mix in one directory, and temporary access would turn into standing access. Having the system quietly sort messages into sessions is no better: nobody notices when it sorts one wrong, and access that was already approved could be borrowed by another command.

If a real model keeps assigning tasks wrongly and better prompts do not help, people will choose between "answer directly" and "new task" themselves.

**Decisions**: D-32, D-69
**Guaranteed by**: INV-15, `test/contracts/front.test.ts`, `test/contracts/one-card.test.ts`

### P-03 Ask people only what people have to decide

What can be detected is detected, what can be repaired is repaired, and what can be preselected has a default. Installation asks only for a model and a chat app; before a step is added, check whether it can be done automatically. When something goes wrong, stop at that item, give the reason and the next step, and let a person decide whether to retry.

This principle has a clear limit. What runs automatically comes from checks the server makes on the spot, not from the request of a web page. For anything that needs administrator rights, the operating system asks for the password; the page never touches it, and no standing privilege is left behind. Before a large download or a risky mode, state the cost and ask for confirmation.

**Decisions**: D-64, D-82, D-113, D-114, D-115, D-116, D-118, D-136
**Guaranteed by**: INV-12, `test/scenarios/setup-guide.test.ts`, `test/scenarios/repair.test.ts`, `scripts/governance/nav.ts`

### P-04 State facts, never guesses in their place

Every sentence in the interface should be fit for a released product: which item it is, what happened and what can be done. What is up for approval is filled in by the service from facts, not from the model's description. A log entry without a level is treated as an error, because one report too many is better than one missed. A capability that has not been verified is described as not verified.

Inferring severity from words such as "failed" or "unable" both misses problems and raises false ones. Changing how the agent behaves to make the interface look better is not acceptable either.

**Decisions**: D-65, D-117
**Guaranteed by**: `scripts/governance/copy.ts`, `src/config/log.test.ts`, `test/scenarios/service-config.test.ts`

### P-05 Code is for everyone, the interface is for its users

Code, comments and prompts are in English, whoever deploys the service chooses the language of the interface, and answers are in the language of the question. Translations are looked up by the English original, and a missing or outdated one fails the check. The product does not assume which region its users are in; download sources are chosen by measured speed.

Several people read the same card and there is only one log, so the language is set per service and not per person. If a third language is needed, or a language whose words change with number, switch to an established internationalization library.

**Decisions**: D-123
**Guaranteed by**: `scripts/governance/lang.ts`, `scripts/governance/translated.ts`, `src/lang/index.test.ts`

## 2. Security

### P-06 Credentials do not enter the agent's environment

An agent in the sandbox only sees placeholders. Real credentials are used in two places only: the gateway and the model relay write them into request headers, and the separate process of a server-side tool gets the ones an admin confirmed.

This relies neither on the agent's good behavior nor on filtering its output: once a credential is in the context, it can turn up in code, logs or messages. Credentials are not encrypted on the machine, because the service has to be able to restart unattended and the key to decrypt them would have to be on the same machine, so encryption would add no real protection. The actual controls are that only the service account can read the files, and that backups leave credentials out by default.

**Decisions**: D-12, D-38, D-97, D-120
**Guaranteed by**: INV-01, INV-22, `test/scenarios/backup.test.ts`

### P-07 The network layer is the security boundary; prompts and hooks are not

The gateway is the only way out of the sandbox. It judges by address and method alone whether a request reads or writes and which resource it concerns, and does not parse the content of requests. It lists the addresses that are allowed, never the ones that are forbidden.

Writing a command differently is enough to get around a check of the command string, so hooks are only there for convenience. Guessing the operation from the content leads to misjudgments and ties the system to one platform. Opening everything and then excluding some always leaves gaps, because the ways to rewrite an address cannot be listed exhaustively. Which session a request belongs to is decided only by the channel between the service and the runner process; no claim inside a request counts.

**Decisions**: D-38, D-41
**Guaranteed by**: INV-02, INV-07, INV-11, `src/gateway/attack.test.ts`, `scripts/governance/modules.ts`

### P-08 Hold the key goals and accept the other risks explicitly

There are only two security goals: credentials do not leak, and resources cannot be written without access. The other risks are written down one by one and accepted. For example, an agent under prompt injection can encode what it has read into a read request that is allowed.

Trying to remove every risk brings in several overlapping mechanisms, paid for by every day of ordinary use. Likewise, every limit has to answer three questions: what it prevents, where the number comes from, and what people see when they reach it. A limit that cannot answer all three is not added. Groups that can read sensitive resources have stricter rules.

When a team brings in members who are not fully trusted, the first change is that a new requester gets a new working directory.

**Decisions**: D-38, D-91
**Guaranteed by**: `src/config/setup.test.ts`, `test/scenarios/recycle.test.ts`, review

### P-09 Direct mode is an informed choice, not the default

The sandbox is the default. Direct mode runs the agent as the user of the machine. It can do more, but access per person, approvals and audit are no longer security boundaries, so an admin has to choose it actively after reading what it means.

The relation between the two modes is fixed: direct mode is everything the sandbox can do, plus what the machine can do, minus the restrictions. What the team provides exists in both modes, and differences have to be registered with a reason, so that the two modes do not drift into two products. The environment of a task in direct mode is defined by the service and does not depend on where the service was started from.

The guarantees for bots in the sandbox assume that everyone who can use a bot in direct mode is trusted. Where that does not hold, move the bot in direct mode to another operating system user or another machine.

**Decisions**: D-63, D-81, D-86, D-99
**Guaranteed by**: `scripts/governance/modes.ts`, `test/scenarios/direct-team.test.ts`, `test/scenarios/mixed-bots.test.ts`, `test/scenarios/mode-switch.test.ts`

## 3. Access

### P-10 Reading follows the group, writing follows the person

What a group can read is configured by an admin and does not change with the members or the requester. What can be written depends on the requester of the turn. The service does not answer in groups with people from outside the organization, or whose members cannot be confirmed.

Answers are posted in the group for everyone to see, so limiting reading by who asks does not stop the content from being passed on. If the access common to all members were used, inviting one person would quietly take abilities away from the bot, and nobody could say why. If writing followed the group as well, anyone could change code with the group's access.

**Decisions**: D-08b
**Guaranteed by**: INV-03, INV-04, INV-06, `src/policy/policy.test.ts`, `test/scenarios/isolation.test.ts`

### P-11 Access is derived from relations, and only an admin in person can change it

Access is one table of relations plus three fixed rules: who can read, who can write and who can approve. Admins change relations, not rules, so every permission can be traced to where it comes from.

Grants are kept in the service's database and not in a repository, because agents can push code to repositories. An agent can draft configuration, but the draft has no effect until an admin confirms it, and what takes effect is exactly what was shown at that moment. Handling something in the admin console takes the same path as a card in the chat, so there is one set of rules. What a person has to state in person, an admin cannot do for them either.

With at most fifty people and fixed rules, a separate authorization service is not needed, and when it stopped the whole system would stop with it. Relations are written the same way as in general-purpose solutions, so it is possible to migrate as the team grows.

**Decisions**: D-08b, D-45, D-112
**Guaranteed by**: INV-05, INV-12, `src/policy/policy.test.ts`, `test/contracts/console-approve.test.ts`

### P-12 An approval grants one-time access; it does not endorse content

When write access is missing, the request is refused and an approval request is created. After approval the agent runs the operation again. The access is only for the person who asked and only valid in the turn that follows. Operations whose parameters really have to be checked become server-side tools, where the approval covers that complete set of parameters and files.

Storing the original request and replaying it after approval looks precise, but it means storing large amounts of data, preventing double execution and understanding the operations of every platform. Tasks with nobody present are the exception: access for a single turn means nothing to them, so the access is granted to that one task when it is created. It ends when the content changes, and does not widen the requester's own access.

After the access decision there is one more checkpoint, off by default. It can only be stricter, cannot modify requests, and turns into an approval request when it fails.

**Decisions**: D-29, D-103
**Guaranteed by**: INV-08, `src/policy/actions.test.ts`, `src/policy/jobs.test.ts`, `test/scenarios/approval.test.ts`

## 4. Sessions and tasks

### P-13 Every turn is a separate process

A process starts when a turn begins, its whole process group is cleaned up when the turn ends, and the next turn resumes from the transcript. Starting costs about a second and buys clear boundaries: nothing changes state between two turns, every turn has a definite requester, and resources do not pile up with the number of threads.

A turn ends when the whole call ends, not when the first result arrives; otherwise the output of subtasks would be lost. A process that has to live longer must be registered, with an owner and a time limit, and is handed to the service manager of the operating system instead of a home-made daemon.

**Decisions**: D-30, D-102
**Guaranteed by**: INV-09, `test/scenarios/turn-lifecycle.test.ts`, `test/scenarios/background.test.ts`

### P-14 A requester's identity cannot be borrowed

The requester of a task and their words are filled in by the service from the message that triggered it, and the agent cannot change them. Only additions from the requester can enter a running turn; what others say starts another turn. Messages from other tasks are marked with their origin and do not count as commands, let alone as approval.

A turn uses the requester's access, so letting in what bystanders say would let them borrow it. The front desk reads the chat of the whole group and is the easiest to mislead, so it is read-only: it cannot write files, run commands or request access.

**Decisions**: D-69, D-70, D-108
**Guaranteed by**: INV-03, INV-14, INV-15, `test/contracts/interject.test.ts`, `test/contracts/task-mail.test.ts`, `test/contracts/shared-tasks.test.ts`

### P-15 The service does the waiting, and tasks can be interrupted at any time

When a task has to wait for checks, a review, a time or quota, it registers this and exits, and the service wakes it when the condition is met. Neither a restart of the service nor a network failure should lose work. Continuing automatically has a limit on count and time, and temporary approvals do not carry over.

Keeping a process running in order to wait uses memory and loses everything on a restart. Relying on the agent to remember to register is not dependable either, so the service follows the pull requests it pushes automatically. The service only continues the work and never merges by itself: whether to merge is up to people. When a command is interrupted while running, it is not run again automatically, because importing or publishing something twice does more damage than confirming once more.

When there are so many platforms to wait for that each needs its own check, switch to having the platforms send notifications, which will need a public address.

**Decisions**: D-70, D-104, D-110
**Guaranteed by**: INV-14, INV-23, `test/contracts/retry.test.ts`, `test/contracts/follow.test.ts`, `scripts/governance/principles.ts`

### P-16 Standing tasks need confirmation in person

A scheduled task is drafted by the agent and takes effect only after the requester confirms it; from then on its content counts as the requester's words. A scheduled task cannot create another one. One started by messages in a group is read-only, because every run brings in something others wrote.

Scheduled tasks bring no additional access. The real new risk is that a sentence in a chat or on a web page leads the agent to leave a standing task behind, and that is exactly what the confirmation is for. An admin can change which bot and model run it, because the content, identity and access stay the same; only the person themselves can change the content.

**Decisions**: D-101, D-107, D-135
**Guaranteed by**: INV-15, `test/contracts/schedule.test.ts`, `test/contracts/schedule-setup.test.ts`, `test/contracts/schedule-message.test.ts`

### P-17 The core knows neither the chat app nor the code platform

The core only has spaces, threads, messages, identities and approval requests. How a card is rendered, and what to fall back to where an ability is missing, is up to the channel adapter. In the same way, access decisions only know "system, resource, read or write", and the differences between platforms exist only in the connection declarations.

If abstraction waits until the second platform is connected, the concepts of the first have long since seeped into policy and sessions. All adapters pass the same contract tests, and all connection declarations the same set of attacks. Files follow the same idea: the agent only deals with an inbox directory and an outbox directory, and does not have to learn a tool for each channel.

**Decisions**: D-32, D-41, D-74, D-131, D-132, D-133
**Guaranteed by**: INV-10, `scripts/governance/principles.ts`, `test/contracts/channel-adapters.test.ts`, `src/executor/outbox.test.ts`

### P-18 Context is a resource with a budget

Every piece of text that goes into the context has a limit that a check verifies, and raising a limit needs a reason. Requirements without exceptions are guaranteed by code; prompts only explain why. Everything the agent actually receives can be viewed in the admin console, and content that is not registered fails a test.

Context without a budget only grows, and every request pays for it. Content that changes goes into the message of the turn and not into the system prompt, so that tasks of the same group can share the cache. A group's own additions are at the end of the system prompt and stay the same while the cache lasts; a message tells of changes. The limit on the length of a conversation is a compromise between cost and forgetting, and can be adjusted per bot.

**Decisions**: D-84, D-106, D-111, D-121, D-128, D-130
**Guaranteed by**: `scripts/governance/prompt-limits.ts`, `test/contracts/prompts.test.ts`, `src/executor/context-window.test.ts`

## 5. Agents and models

### P-19 Use existing agents and change only what is necessary

The agents that do the work are the vendors' official programs. The whole process goes into the sandbox, and inside it nothing is asked command by command. The system changes an agent only where the way it runs, security or the connection to models requires it, and records the reason. Each agent is one driver, and replacing an agent does not affect sessions, access or the gateway.

Building our own agent would mean chasing upstream forever. Making it behave differently for the sake of the interface would lower its own quality. Dependencies whose unpublished interfaces are used are locked to a version, so that every upgrade is a deliberate review.

**Decisions**: D-05, D-63, D-92
**Guaranteed by**: `scripts/governance/modules.ts`, `scripts/governance/modes.ts`, `test/contracts/swapper.test.ts`, `test/scenarios/pi.test.ts`

### P-20 Bots are separate, team resources are shared

Several bots share the members, access, repositories, environment and notes, while conversations, directories, models and credentials are separate for each. An API key is only sent to the address registered with it; changing the address amounts to adding an account.

Installing one service per bot would mean maintaining configuration and knowledge twice. Giving each bot its own session layer would mean that every place that queries all tasks could miss a filter. Accounts are registered independently of bots, so deleting a bot does not affect others that use the same account.

**Decisions**: D-88, D-90
**Guaranteed by**: INV-19, `test/scenarios/many-bots.test.ts`, `test/scenarios/accounts.test.ts`

### P-21 Respect the providers' boundaries

Signing in to a subscription account is done and stored by the official program; the service neither reads nor stores the credentials in it. When switching to a backup account, devices are not disguised, the network exit is not changed, and conversations are not rewritten to hide the connection between accounts. Whether switching complies with the terms is for whoever deploys the service to confirm.

If the service kept the sign-in credentials itself, switching could be truly seamless, but that goes beyond what providers allow. The tools that come with an account do not pass through the approvals of this system, so they can be turned off for each bot. If a provider no longer allows a way of signing in, that way is removed and the rest is unaffected.

**Decisions**: D-78, D-92, D-105, D-119
**Guaranteed by**: `src/executor/login-rules.test.ts`, `test/scenarios/own-login.test.ts`, `test/scenarios/switch-account.test.ts`, `src/brain/web/console/account-tools.test.ts`

### P-22 No lock-in to a model, no quota used without being asked

Models can be replaced. Before a change, the new one has to actually answer once; it takes effect only if that succeeds, and otherwise the existing configuration stays. Every task records the model it really used and its usage. Only tasks, automatic continuation and clicks by people send anything to a model; starting the service and opening a page do not.

If the chosen model stops working, the task fails and is not switched to another one, because cost and quality would otherwise change without anyone knowing. Automated tests only use simulated models.

**Decisions**: D-13, D-80, D-104
**Guaranteed by**: INV-05, `test/scenarios/model-choice.test.ts`, `test/scenarios/plan.test.ts`, `src/gateway/relay.test.ts`

### P-23 A network line may break, but never be bypassed

Model requests that are assigned a line can only leave through it. If the line is down they fail and do not fall back to the machine's own network. In sandbox mode the kernel guarantees this: the process that sends the requests has no other way out. Direct mode has no such boundary and can only be checked afterwards, which the interface states plainly.

If code had to remember to "use the proxy for this request", one missed place would connect directly without any error. The traffic of the work itself does not use the line; if it had to, a virtual network interface would be the right way, not a longer list of domains.

**Decisions**: D-77, D-89
**Guaranteed by**: INV-16, `test/scenarios/line.test.ts`, `test/scenarios/line-per-bot.test.ts`

## 6. Environment and tools

### P-24 The environment is shared, changes do not affect others

One script describes the team's environment, which is built from scratch into a read-only snapshot. Every thread adds its own layer on top, where it can install and change anything and only affects itself. A change everyone should have is made by changing the script and having it reviewed.

In one shared writable environment, two threads would break each other's work, and replacing a common program could borrow the access of the next person. If the environment of a thread were saved as the snapshot, nobody would know what else was in it, and it could not be rebuilt. If projects commonly need containers or several systems side by side, switch to a container executor; the script can stay.

**Decisions**: D-05, D-75, D-127
**Guaranteed by**: INV-13, `src/executor/repo-command.test.ts`, `test/scenarios/environment.test.ts`, `src/config/default-setup.test.ts`

### P-25 Code without a remote repository has a home too

For projects without a code platform the service acts as the remote repository: with a creator, access and history. It refuses to rewrite history, and a project can move to a code platform at any time.

If several threads shared one directory, they would overwrite each other. If the service collected the changes after every turn, nobody would be there to resolve a conflict between two of them. This does not grow into a code platform: once browsing code and opening pull requests is commonly needed, connect an existing platform.

**Decisions**: D-87
**Guaranteed by**: INV-07, `test/scenarios/local-projects.test.ts`, `src/policy/claim.test.ts`

### P-26 Use official tools, authorized by declaration

External systems are connected through the vendor's official command line where possible, not through wrappers of our own. Each connection is one declaration, from which its listing, form, verification, approvals and records are generated. Every call is a separate process that only gets the declared credentials and only connects to the declared addresses. Commands that are not listed always count as writing.

Actions we wrapped ourselves would never be enough, and organizing by scenario would scatter one system over many places. External tools that change often are pinned to a version and updated only after a person has checked it. When websites are visited with real accounts, the platform limits the frequency instead of trusting the agent to hold back.

**Decisions**: D-44, D-93, D-97, D-118
**Guaranteed by**: INV-17, INV-21, INV-22, `test/scenarios/tools.test.ts`, `test/scenarios/cli-tools.test.ts`, `src/tools/pace.test.ts`

### P-27 Members stay in control of their own computers

A member can let the agent work on their own computer. The computer opens the connection, and both sides verify each other's identity. In private chats, groups and scheduled tasks alike, only the owner can use it and only with their own consent, which they can withdraw at any time, as they can disconnect it. The computer is not trusted: it cannot make the service run commands or read files, and it does not get the team's credentials.

If every computer had to allow remote login, one compromised service would take all of them with it. On a member's computer the agent has no sandbox. That is the price of what it can do, and the interface says so. If it has to work over the public internet, or others have to use someone's computer, design it anew.

**Decisions**: D-85, D-95, D-134
**Guaranteed by**: INV-18, `test/contracts/computers-where.test.ts`, `test/scenarios/computers.test.ts`, `test/scenarios/computer-direct.test.ts`

## 7. Team knowledge

### P-28 Knowledge comes from real use and can be checked item by item

The basic unit of shared knowledge is the note: one file each, with a source and an author. A note can be turned off on its own, and the original question can be used to compare the answers with and without it. Rules and skills affect everyone, so people review them in a pull request.

The greatest risk of shared knowledge is that it gets worse as it grows. An evaluation set is too expensive for a small team, and a ranking by number would reward piling things up. Turning one note off and comparing is the cheapest test there is. The agent's own memory decides what to record; the system only defines at which level it is stored. The group and personal levels decide which threads a note is brought into; they are not a means of keeping secrets.

**Decisions**: D-09
**Guaranteed by**: INV-06, `test/contracts/notes.test.ts`, `test/scenarios/notes-loop.test.ts`

### P-29 Defaults can evolve, and the team's changes come first

After the service is upgraded, the team's repository merges the new template automatically: unchanged files are updated, changed ones keep the team's content, deleted ones are not put back, and the team's rules are never changed automatically.

The default files in the team's repository are a copy. Unless they are merged actively, the team never gets improvements and is never told. Changing the template means changing every team that has not customized it, and deserves the same care.

**Decisions**: D-83
**Guaranteed by**: `test/contracts/template.test.ts`, `test/scenarios/template.test.ts`

## 8. Operation

### P-30 Every upgrade can be undone

Every version is stored separately, and switching only changes a pointer. A new version that cannot start is rolled back automatically. A rollback only replaces the program and does not revert the data, because access that was withdrawn would otherwise come back. This leads to one hard rule: **the database structure is only added to, never changed or removed**, so that an old program can always read new data.

Updates are triggered by an admin and do not happen unattended: being able to merge code into the main branch should not mean being able to replace a service that holds every credential. A branch that has not been merged can be tried, but only a branch of the source repository, never code from a fork.

**Decisions**: D-76, D-94, D-120, D-125
**Guaranteed by**: `scripts/governance/principles.ts`, `test/scenarios/update.test.ts`, `test/scenarios/update-try.test.ts`, `test/scenarios/backup.test.ts`

### P-31 Configuration takes effect as a whole or not at all

The service notices configuration changes by itself and only replaces the parts affected. Everything is prepared first and then switched together; if anything fails, all of it stays as it was. A turn uses the same configuration from start to end.

If configuration were read at the moment of use, one turn could read two different versions, and a credential could go to the wrong address. Restarting on every save would interrupt tasks, and a mistake in the configuration would keep the service from starting. Whoever adds a setting that is read at startup has to state which part is responsible for replacing it.

**Decisions**: D-109, D-129
**Guaranteed by**: INV-19, `test/scenarios/hot-reload.test.ts`, `src/brain/applied.test.ts`

### P-32 Administration on the machine, collaboration on the internal network

The admin console, which can change configuration and long-term access, only opens on the machine the service runs on. Whoever can open it could already run commands on that machine, so nobody gains any power. The task page for members is only open on the internal network, encrypts its content itself, only handles a person's own matters, and cannot change long-term access or configuration. Approve and reject have no keyboard shortcuts, to avoid accidents.

Putting the admin console on the public internet would need a domain, a certificate and a system of logins, with risk and effort out of proportion. If untrusted people who can tamper with traffic are on the internal network, move the task page to a domain and a certificate.

**Decisions**: D-64, D-96
**Guaranteed by**: INV-12, INV-20, `test/scenarios/task-page.test.ts`, `src/task-page/page.test.ts`

### P-33 Three systems, one service

The service only exists for Linux. On Linux it is installed directly; on Mac and Windows the install command sets up a dedicated virtual machine, with the same commands, admin console and abilities. The differences between systems exist only in a small program outside the virtual machine.

The sandbox, the shared environment, background tasks and the network line are all built on abilities of Linux. Writing them once per system would mean implementing everything three times and having three sets of security boundaries. The virtual machine is a boundary as well: the service inside cannot reach the computer outside, and cannot give the program outside any code or address, only request an update.

The price is that memory is not returned automatically after heavy tasks, and that the service stops while the computer sleeps. If speed or stability on real machines gets in the way, first change the kind of virtualization, then reconsider the whole approach.

**Decisions**: D-122, D-126
**Guaranteed by**: INV-18, INV-20, `src/host/host.test.ts`, `src/host/vm.test.ts`, `src/brain/web/in-vm.test.ts`

## 9. Engineering

### P-34 Put rules where they are executed

What types can express does not become a test, what a check can find is not left to review, and what code can guarantee does not go into a prompt. Documents only explain reasons. Everything has a single source, and other places refer to it by number.

Most of the code is written by agents. People do not review it line by line, but they are responsible for the direction. A pull request therefore has to state the decisions made on their behalf, the long-term effect and the situations not covered. A check confirms that this is filled in; people judge whether it is true. Once there are more maintainers, these requirements will be set again.

**Decisions**: D-25, D-41
**Guaranteed by**: `scripts/governance/check.ts`, `scripts/governance/check-pr.ts`, `test/governance/principles.test.ts`

### P-35 A test is worth what it catches

The measure of a test is not number or coverage, but whether it fails when the code is broken on purpose. Every rule is tested only at the cheapest layer that can find the problem. The two slower layers have a limit on their total; when it is reached, trim before adding. A test that fails occasionally is treated as a defect and not hidden by running it again. Tests do not access the internet and do not use real accounts.

Assumptions about external systems are verified before designing: read the official documentation and the upstream source, and write a minimal experiment where needed. What has not been verified in a real environment is marked as such in the documents.

**Decisions**: D-13, D-25
**Guaranteed by**: `scripts/governance/tests.ts`, `scripts/mutate.ts`, `scripts/offline.ts`

### P-36 Stay small and understandable

One language, one package, one process, with directories by module. Modules only interact through the types in the contracts, and every dependency is registered. Files, functions and documents have length limits; what exceeds them is split, and the limit is not raised. Where the platform's own abilities are enough, no dependency or permanent service is added.

Before 1.0 the only guarantee is that upgrades work: data and access are not lost, while old commands, formats and names are deleted without keeping aliases. Structure kept for needs that do not exist yet is a cost that everyone who comes later has to understand.

**Decisions**: D-07, D-25, D-100
**Guaranteed by**: `scripts/governance/modules.ts`, `scripts/governance/check.ts`, `biome.json`

### P-37 No personal information in the repository

Code, documents, tests and records of experiments only use made-up names, addresses and identifiers. Private email addresses, home directories, real user IDs of chat platforms, links to internal sessions and real keys all fail the check.

What has been published cannot be taken back, so it has to be stopped before it is committed, not cleaned up before a release. The check only recognizes common formats and does not replace a full scan before publishing.

**Decisions**: D-12, D-124
**Guaranteed by**: `scripts/governance/principles.ts`, `test/governance/principles.test.ts`

## How to use this document

- **Before proposing a change**, make sure it agrees with the principles concerned. If it conflicts with one, say whose premise has changed and let the maintainer decide, instead of working around it.
- **When adding a decision**, add its number to the "Decisions" of the principle it belongs to. If none fits, it may only be a detail inside a module, or a new principle may be needed.
- **When adding a principle**, write "Guaranteed by" first. If no check can be written, explain why and mark it "review"; there should be as few of these as possible.

<!-- English version of docs/design.md at b106b64cdcea -->
