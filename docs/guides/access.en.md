# Connect systems and manage access

> Which systems can be accessed and who can write is configured on the machine that runs the service. Changes take effect immediately, without a restart.
> For daily use there are "Members", "Groups", "Repositories" and "External tools" in the admin console. This page explains the rules behind them and the matching commands, for scripts, internal systems and sensitive repositories.

Commands use the data in `~/.team-harness` by default; `--data-dir` chooses another directory. The complete rules are in the module documents on [policy](../modules/policy.md) and the [gateway](../modules/gateway.md) (in Chinese).

## Access model

| Access | Who decides |
|---|---|
| Reading business repositories | Every enabled group |
| Reading sensitive repositories | Only groups chosen by an admin. Such groups keep no notes, cannot search the web and cannot open websites that are not connected |
| Writing to repositories | The access of the requester. Without it, the owner of the repository or an admin approves |
| Changing long-term access and connected systems | Admins only. All admins are notified of every change, and it can be undone |

Groups with external members cannot be used. Pushing to and merging into main branches is governed by the code platform, so enable branch protection there.

## Connect a code platform

GitHub, GitLab and Gitee are built in, including pulling, pushing, opening PRs or MRs, commenting and reading CI. The command first lists the operations it will allow and takes effect once you confirm. Running it again replaces the earlier configuration.

- `--repos`: business repositories; `'shop/*'` matches a whole group.
- `--sensitive`: sensitive repositories, listed one by one.

### GitHub

A GitHub App is recommended. Each request gets a token that is limited to the current repository and valid for one hour, and the full `gh` command works.

In the admin console, click "Connect repositories" under "Repositories", then "Create a GitHub App", confirm and choose the repositories. Those you selected one by one on GitHub are already selected the first time; decide which are sensitive and save. To create the app by hand:

1. In GitHub, create an app under **Settings → Developer settings → GitHub Apps**, turn off the webhook and set it to install **Only on this account**.
2. Set repository permissions: read and write for Contents, Pull requests and Issues; read-only for Actions, Checks and Commit statuses. If agents should be able to re-run checks, set Actions to read and write. Do not grant Workflows, so that agents cannot change the CI configuration. Whatever the app is allowed to do, agents can do in the repository, so grant only what is needed.
3. Install the app on the repositories to connect. If the Harness repository is on GitHub too, include it.
4. Generate a private key and enter it:

```bash
team-harness key set github-app < private-key.pem       # delete the downloaded file afterwards
team-harness connect github --app-id 123456 --repos 'acme/*' --sensitive acme/salary
```

For GitHub Enterprise Server, add `--host git.corp`.

`gh pr create` and some other commands use GraphQL, where the gateway cannot tell which repository is accessed. The token therefore only covers the repositories the requester can write to in this task, or, if there are none, read access to those the group can read. To look at other repositories at the same time, use `gh api`.

### GitLab, Gitee, or GitHub with an access token

Create a dedicated account and an access token limited to the repositories in question. Do not use the token of a platform administrator.

```bash
team-harness key set gitlab --owner "Alex Chen" --expires 2027-03-01
team-harness connect gitlab --host git.corp,10.0.0.5:443 --repos 'shop/*'
team-harness connect gitee --git-user <login name> --repos shop/order-service
```

- With an access token, only the API endpoints on the built-in list are allowed, as it was when you connected. After updating Team Harness, connect again to use endpoints that were added.
- For internal systems, give both the domain and `IP:port`. If they use a private CA, set `NODE_EXTRA_CA_CERTS` before you start the service or run `service install`.
- Separate tokens for reading and writing are recommended: enter a read-only token as well and add `--read-key <name>` when connecting.
- Creating and changing issues is not supported on Gitee, because its API does not name the repository in the address and the gateway cannot check access.
- The built-in rules for GitLab and Gitee follow the official documentation and have not been tested on the real platforms. If a request is refused, adjust the configuration as described below, based on the reason given.

## Local projects

Projects without a remote repository are stored on this machine by the service. Any member can have an agent create one in a thread, without approval, and new threads include it from then on.

| Created in | Who can read | Who can write |
|---|---|---|
| An ordinary group or private chat | Every enabled group | The requester and admins; for other members the requester approves |
| A group that can read sensitive repositories | Only that group | Same as above |

- Under "Repositories" in the admin console you can view, download and delete local projects, and change their level and write access. Deleted projects can be restored for 30 days.
- If you need PR reviews or continuous integration, create an empty remote repository, connect it, and move the project on its page. The full history and write access move too, and the old address points to the new repository.
- This is the only copy of the code, so [back it up](install.en.md#back-up-and-restore) regularly.

A Harness repository stored on this machine also appears here; writing to it is approved by an admin.

## Connect Feishu Docs

Agents use the official command line `lark-cli` (part of the default shared environment) to search and read documents. Writing needs approval. It acts as an app, never as a member.

1. In the Feishu developer console, create a separate **Custom App** for documents. Do not use the bot's app.
2. Enable `wiki:wiki:readonly`, `docx:document:readonly` and `search:docs:read`; to read sheets and bases, also `sheets:spreadsheet:readonly` and `bitable:app:readonly`. Create a version and publish it.
3. In the member settings of the wiki, add the app as a member who can read.
4. In the admin console, click "Add a tool" under "External tools", choose Feishu documents, and enter the App ID and App Secret. Once verified, the wikis it can read are listed.

Or on the command line:

```bash
team-harness key set feishu-docs
team-harness connect feishu --app-id cli_xxx
```

- The address of a document does not say which wiki it is in, so groups cannot be told apart by wiki. Whatever the app can read is open to every group that can use it. Add the app only to wikis that all of these groups may read; for sensitive content set "Available to" to "only the groups named (sensitive)".
- Write access can be granted separately for documents, sheets and bases, for example `team-harness grant feishu:on_xxx write feishu/docs`.
- Messages, contacts, calendars, deleting and changing sharing permissions are not included.

## Connect internal systems

Prometheus and Grafana can be added directly in the admin console. Other HTTP APIs are connected with a configuration file, and the system's own command line keeps working in the sandbox. If reading and writing cannot be told apart by method and path, requests have to be signed, the protocol is not HTTP, or you only want to open a few fixed operations, use [server-side tools](tools.en.md).

| Example | For | Notes |
|---|---|---|
| [logs.json](access/logs.json) | Searching logs | |
| [kubernetes.json](access/kubernetes.json) | Looking at pods, logs, events and workloads with `kubectl` | Resources are namespaces. Secrets, `exec`, jobs and all writing are left out |

Change the addresses, credential names and resources in an example and connect it, or export a built-in configuration and change that:

```bash
team-harness connect gitlab … --print > my.json
team-harness connect my.json
```

`keys` takes the names of credentials, not their content. `category` is where it appears under "External tools". `check` is the full address read by "Verify connection"; it has to be an address that `routes` allows to be read. Both are optional. Endpoints not listed in `routes` are always refused.

**Using kubectl**: install `kubectl` in `env/setup.sh` of the [shared environment](environment.en.md) and write this configuration. The token is a placeholder that the gateway replaces:

```bash
kubectl config set-cluster corp --server https://k8s.corp:6443
kubectl config set-credentials agent --token placeholder
kubectl config set-context corp --cluster corp --user agent && kubectl config use-context corp
```

**Managing it in the Harness repository**: run `team-harness connect --export logs` to export the current configuration, save it as `access/logs.json` in the Harness repository, and change it by PR from then on. After merging, the admins receive the changes, which take effect once approved. "Overview" in the admin console also shows all changes and lets you handle them, which is where to approve when there are too many for a card.

**Security check**: each time a system is connected, attack cases run automatically. They check whether other resources can be reached by rewriting a request, and whether the configuration includes risky endpoints such as managing members or issuing credentials. Failures are listed; fix them and connect again.

**Systems that only offer an administrator account**: say so when you connect them. All attack cases then have to pass, the credential needs an owner and expiry date, and you confirm by typing the name of the system. Code platforms cannot be connected this way.

**Emergency stop**:

```bash
team-harness connect --off logs     # stops all access at once; configuration and permissions are kept
team-harness connect --on logs      # resume
```

## Admins and groups

```bash
team-harness admin add feishu:on_xxx                       # add an admin
team-harness open feishu:oc_xxx                            # enable a group
team-harness grant feishu:oc_yyy read gitlab/shop/salary   # let a group read a sensitive repository
```

In the admin console you choose people and groups by name and need no numbers. Mentioning the bot in a group that is not enabled also sends the admins a request.

## Write access

Write access need not be set up in advance. When a member does not have it, the owner receives an approval card and can approve once; an admin can also approve that member or their role for the long term. Admins can handle requests under "Overview" or "Approvals" in the admin console too, with the same effect as the card; whoever acts first decides. If long-term access is granted under "Members" while a task waits, the task continues by itself. Requests not handled within 7 days expire, and the requester can click "Retry" on the card of the task to ask again.

**Several members in one thread**: access only goes by the requester of the current task, but a thread shares one working directory. Scripts left by an earlier member may run in a later task with the access of its requester. Only put members who trust each other in the same group. The page of a task in the admin console lists earlier requesters.

To grant access in advance, choose the member under "Members" in the admin console and select one or more repositories; what will be granted is listed before you save. Or on the command line:

```bash
team-harness grant feishu:on_aaa member role:backend
team-harness grant role:backend write gitlab/shop/*              # to a role, long-term
team-harness grant feishu:on_bbb write business --days 30        # to a person, 90 days by default
team-harness grant feishu:on_ccc own gitlab/shop/order-service   # as owner, who can approve single writes
team-harness why order-service                                   # who can write, and where that comes from
team-harness revoke feishu:on_bbb write business                 # revoke
```

You can also ask the bot in a group: "who can edit order-service", `/scope` (what this group can read) or `/whoami` (your own number).

<!-- English version of docs/guides/access.md at ec9c9972b365 -->
