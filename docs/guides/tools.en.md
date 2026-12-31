# Let agents use the team's systems

> By default the sandbox can only work on code and open web pages. Documents, logs, databases and internal systems are connected by the team one at a time: agents use the vendor's official command line, credentials stay on the server, queries run directly, writing needs approval, and every use is recorded. This works in sandbox mode and direct mode; in direct mode, writing needs no approval. See [Direct mode](direct.en.md#use-what-the-team-has-connected).

## Add a tool

Systems are grouped by purpose. Click "Add a tool" under "External tools" in the admin console, choose the vendor, prepare a dedicated account as described on the page, fill in the form and click "Save and verify".

| Category | Built in | What agents use |
|---|---|---|
| Collaboration | Feishu bots; Feishu documents, wikis, sheets and bases | The official command line `lark-cli`; see [Connect Feishu Docs](access.en.md#connect-feishu-docs) |
| | Slack | The official command line `slack` |
| | Notion | The official MCP server; see [Connect Notion](#connect-notion) |
| Code platforms | GitHub, GitLab, Gitee | `git`, `gh`, `glab`; see [Connect a code platform](access.en.md#connect-a-code-platform) |
| Cloud platforms | Alibaba Cloud, AWS, Tencent Cloud, Volcano Engine | The official command lines `aliyun`, `aws`, `tccli`, `ve` |
| Monitoring | Prometheus, Grafana | HTTP API, read-only |
| Databases | PostgreSQL, MySQL | Listing the schema and running read-only SQL |
| Public information | OpenCLI: market data, news, trending lists, trains, papers and more; after signing in also Xiaohongshu, Douyin, Zhihu and others | The command line `opencli`; see [Look up public information](#look-up-public-information) |
| Internal systems | The team's own back offices, scripts and MCP servers | Declared by the team, as described below |

All of them work the same way: credentials stay on the server, queries run directly, writing needs approval, you can choose which groups may use them, and every use is recorded. If you have several accounts for a cloud platform, database or Slack, add it several times under different names.

For databases you can paste a connection string, such as `postgresql://readonly:password@orders-db.corp:5432/orders`. The service splits it into address, database, user and password. Or expand "Fill in the fields one by one". The password is stored as a credential, and the connection string is not stored.

<img src="../assets/en/tool-add-database.png" alt="Adding PostgreSQL: paste a connection string and choose the groups in the same form">

These limits come from the vendors' command lines or APIs:

- **Slack**: channels the app can read are open to every group that can use the tool; groups cannot be told apart by channel. Add the app only to channels that all of these groups may read.
- **Tencent Cloud**: commands for object storage (COS) are not included. The machine of the service needs Python 3.10 or later.
- **Volcano Engine**: the official command line does not include the log service (TLS).

For other systems, let an agent draft it: send "@bot connect Jira for us, so that you can look up and comment on issues" in a group, and it writes the configuration and opens a PR on the Harness repository. After merging, an admin checks it and enters the credential. If you write it yourself, take the first way that works:

| Situation | Way |
|---|---|
| Only a command-line tool or software is missing, no credential is needed | Change `env/setup.sh`; see [Shared environment](environment.en.md) |
| An HTTP API with a token in a header, where method and path tell reading from writing | [Configuration file](access.en.md#connect-internal-systems), with examples for logs and Kubernetes |
| There is an official command line, but requests have to be signed or the protocol is not HTTP | Server-side tool, [using the official command line](#use-an-official-command-line) |
| There is an MCP server | Server-side tool, [forwarding to the MCP server](#forward-to-an-mcp-server) |
| Scripts of the team, SSH, or only a few fixed operations | Server-side tool, [writing your own](#write-a-tool) |

## Look up public information

OpenCLI is an open-source command line that looks up public information on Eastmoney, Sina Finance, 36Kr, Toutiao, 12306, Google News, Hacker News and other websites, without an account. Xiaohongshu, Douyin, Zhihu, Bilibili, Weibo, Xueqiu and searching WeChat articles have to be opened in a browser; see [Sign in to websites](#sign-in-to-websites).

1. Choose OpenCLI under "Add a tool" and enter the sites to open. The page lists all of them.
2. Click "Save and verify". The service downloads the program, checks its checksum and makes one query on the first site.
3. Ask in one of the groups you chose (you can change the groups later on the page of the tool), for example "@bot look up the share price of Kweichow Moutai and today's financial news".

- **Version**: updated and rolled back with Team Harness. Sites added by an update have to be added by an admin under "Open sites" on the page of the tool.
- **Reading and writing**: queries run directly. Publishing, commenting, liking, following and deleting are approved each time. Content of the account itself, such as notifications, history and favorites, is not available, nor are commands that download files.
- **Stability**: these are not official APIs. When a website changes, single commands may fail until an update. If queries are too frequent, a website may refuse them for a while.

### Sign in to websites

Once a site that needs a browser is open, the page of the tool shows "Website logins":

1. Click "Install the browser component". The service downloads Chrome (about 210 MB, about 440 MB on disk once installed). It needs no display and only supports Linux.
2. Click "Open the login screen". The page shows the browser on the server, where you can scan a code, enter a phone number and verification code, or drag a slider.
3. When the page changes after you sign in, it is checked once automatically. If that does not happen or fails, click "Check login". Once it passes, the groups that can use the tool can use the site.

When a sign-in expires or a website asks for verification, the agent gives the reason and the admins get a private message; handle it on the same screen. There is at most one notice per website every 6 hours.

- **Bilibili, Weibo and Xueqiu**: some queries, such as trending lists, market data and video details, work without signing in but still need the browser component. Searching Bilibili is unreliable at present and fails for some keywords; fewer results (such as `--limit 3`) sometimes helps.
- **Rate limits**: to protect the account, each website is limited separately, for all groups together:

  | Operation | Interval | At most in 24 hours |
  |---|---|---|
  | Queries and writing together | 10 to 25 seconds, one at a time, at most 60 per hour | 200 |
  | Writing, such as commenting, liking, following, deleting | 3 to 5 minutes | 10 |
  | Publishing | 3 hours | 3 |

  Beyond that, nothing runs and the agent is told when it can continue. The numbers follow the advice of similar tools. They are not published by the websites and do not guarantee that an account is not restricted.
- **Automatic pause**: when a website asks for verification or says that requests are too frequent, everything on that website is paused and the admins get a private message. It resumes once an admin completes the verification on the login screen and "Check login" passes.
- **Rules of Xiaohongshu**: according to [media reports](https://www.woshipm.com/share/6352858.html) (in Chinese), Xiaohongshu announced in March 2026 that accounts that let AI publish or interact now and then will be warned or shown less, and accounts run entirely by AI will be banned. Rate limits do not prevent this, so publishing and interacting is better done by people.
- **Several people at once**: each call uses its own tab, so they do not affect each other. Up to 4 websites are used at the same time; the rest queue, without affecting other tools.
- **Xiaohongshu and Douyin**: browsing and publishing are two separate logins. If you only need queries, the first is enough.
- **Account**: all groups that can use the tool share one account, so use a dedicated one. Automation may violate the terms of a website or get the account restricted.
- **Verification codes** are completed by an admin by hand and never recognized automatically.
- **Resources**: about 1 GB of memory in use, about 2.3 GB with 4 at once. It closes after 10 minutes without use; logins stay in `browser/` in the data directory.
- **System libraries**: if you are told that one is missing, install it with the system package manager. If Chinese text on the screen shows as boxes, install a Chinese font, for example `sudo apt-get install -y fonts-noto-cjk`.
- **Network**: the browser connects directly and does not use the proxy set on the machine.
- **Uploads**: images and videos sent along when publishing can be up to 20 MB in total.
- **Direct mode**: available, but an agent in direct mode runs as the same system user as the service and can read the logins.

## Connect Notion

Click "Add a tool" under "External tools" and choose Notion. The credential can come from two places; it works the same afterwards:

| Way | For | Notes |
|---|---|---|
| Sign in and authorize | All plans | Sign in on Notion's page and agree, then check the account and workspace when you return. You have to sign in again after 180 days at most |
| Paste a token | Business and Enterprise | The workspace owner creates it with **New MCP token** on Notion's developer page. It belongs to the workspace |

Before signing in, prepare a Notion account dedicated to the team. Share only the pages needed with it, and do not connect Slack or cloud drives to it. Guest accounts cannot sign in. Pages the connection can read are open to every group that can use it; groups cannot be told apart by page.

Agents can search and read pages, databases and comments. Creating and changing needs approval. Deleting is not available.

The service renews the access token by itself. The bot sends the admins a private message 14 days before it expires, 3 days before, on the day, and when Notion revokes the authorization. Open the tool and click "Sign in again"; groups and access stay the same. When you remove the tool, the service asks Notion to revoke the authorization.

## How agents use tools

Take a refund that timed out as an example. When the task starts, the agent sees a short list:

```
- aliyun: Alibaba Cloud, logs are in the project shop (run the command aliyun directly; available: sls, cms)
- orders-db: orders database, read-only (query, schema)
```

It runs the official command in the sandbox as usual, or uses other tools through `th`:

```bash
aliyun sls query --project shop --logstore order-service --time-range last_1h --query 'refund and level: ERROR'
th orders-db query --sql "select status, count(*) from refunds group by 1" > ../out/refunds.csv
```

`aliyun` in the sandbox only passes on the arguments and the files named in the command. The service checks that the group may use it, runs the real program in a separate sandbox and returns only the result. The agent never touches the credential and cannot connect to the database directly.

To upload a file, write its relative path in the workspace:

```bash
aws s3 cp report.csv s3://shop-reports/weekly.csv
```

The content of the file is sent to the program on the server along with the command; the program does not access the agent's directory. This command writes, so the approval card lists the complete command and the name, size and content of the file (for text files the beginning, up to 4,000 characters). If the file changes after approval, a new request is needed.

The list is limited to 2,000 characters. With many tools only their names are listed and usage is read when needed, so adding tools does not take up more context.

## Use an official command line

Create `tools/<name>/tool.json` in the Harness repository and say which command to use and what counts as reading:

```json
{
  "description": "Sentry: look up errors and releases",
  "category": "monitor",
  "cli": {
    "command": "sentry-cli",
    "read": ["* list", "releases info"],
    "refuse": ["--auth-token", "--url", "--header"]
  },
  "resources": ["issues", "events", "releases", "projects"],
  "env": { "SENTRY_URL": "https://sentry.corp", "SENTRY_ORG": "shop" },
  "keys": { "SENTRY_AUTH_TOKEN": "sentry" },
  "connect": { "API": "sentry.corp:443" },
  "check": ["projects", "list"]
}
```

The commands and options in this example were checked against the help of `sentry-cli` 3.8.4, but not on a real account.

| Field | Meaning |
|---|---|
| `command` | The command agents run, and the program run on the server |
| `read` | Commands that read, compared word by word from the first; `*` stands for anything within a word, such as `* Describe*`. Everything not listed counts as writing |
| `write` | Commands that sound like reading but return secrets or change data. Takes precedence over `read` |
| `refuse` | Options that are always refused. List every option that can change the identity, address or configuration file, or that reads other options from a file (such as `--cli-input-json`). Abbreviations of an option are refused too |
| `closed` | Optional. With `true`, only the commands in `read` and `write` are available; others do not run and cannot be requested |
| `download` | Optional. For `linux-x64` and `linux-arm64`, the address `url`, the checksum `sha256` and the directory `bin` that contains the program. Without it, the program installed on the machine of the service is used |

- `category` decides where it appears under "External tools": `chat`, `code`, `cloud`, `monitor`, `database`, `public` or `internal`, which is the default.
- `check` is the command run by "Verify connection". It has to be one that reads.
- With `resources`, only commands whose first word is in the list are available, and access can be granted for each, such as `["sls", "cms"]`.
- `connect` accepts forms like `*.aliyuncs.com:443` for all hosts of a domain. Use this only for the vendor's own domains.
- The platform tells reading from writing by the name of a command and does not know what it really does. Use a read-only account as well.

## Forward to an MCP server

Create `tools/<name>/tool.json` in the Harness repository. List only the tools to open and say whether each reads or writes:

```json
{
  "description": "Ticket system: search and comment on tickets",
  "mcp": { "url": "https://mcp.corp/tickets" },
  "keys": { "TOKEN": "tickets" },
  "connect": { "MCP": "mcp.corp:443" },
  "actions": {
    "search_tickets": { "access": "read" },
    "add_comment": { "access": "write" }
  }
}
```

- `TOKEN` is sent as a Bearer token. For an MCP server that runs locally, use `"mcp": { "command": ["…"] }`.
- For an MCP server that needs signing in with a browser, remove `TOKEN` from `keys` and add `"login": {}`. Once enabled, an admin opens the tool in the admin console and clicks "Sign in". To limit what it may do, write `"login": { "scopes": ["read"] }`.
- With `login`, the server has to use HTTPS and support dynamic client registration for OAuth. If the authorization server uses another domain, add it to `connect` too, for example `"AUTH": "auth.corp:443"`.
- Once enabled, `team-harness tool show <name>` lists all tools the server offers.

## Write a tool

`tools/<name>/` contains a declaration and a program in any language. Complete examples: [order back office](tools/order-api/) (HTTP API), [restart a service](tools/restart/) (SSH), [ticket system](tools/issues/) (MCP).

| Field | Meaning |
|---|---|
| `description` | One sentence on what it is for; the agent decides by it whether to use the tool |
| `run`, `cli`, `mcp`, `use` | One of four: the command that starts the program, an official command line, an MCP server, or the name of a built-in tool |
| `keys` | Which environment variable gets which credential, by name. Never put the content of a credential here |
| `connect` | Addresses it may connect to. `"API": "orders.corp:443"` provides `API_ADDR` (the original address, for HTTP programs), and `API_HOST` and `API_PORT` (for databases, SSH and so on) |
| `env` | Other environment variables, without credentials |
| `resources` | Things access is granted for separately, such as several environments |
| `category`, `check` | Optional. The category, and an action that reads, for verifying the connection |
| `timeout` | Longest time for one run in seconds, 60 by default, 600 at most |
| `actions` | For each action: `description`, `access` (`read` or `write`), its parameters `input` and the matching `resource` |

**What the program can expect**:

- The last command-line argument is the name of the action. Parameters are in environment variables `ARG_<PARAMETER NAME IN CAPITALS>` and also arrive as JSON on standard input.
- Exit code 0 means success, and standard output is the result. On failure, write the reason to standard error.
- It uses the commands installed on the machine of the service and cannot install dependencies. Outside the system directories, nothing on the machine is visible, and [tools installed elsewhere](platforms.en.md#tools-on-this-machine) may not work. If you need third-party packages, bundle them into one file. A tool can have at most 100 text files, 4 MB in total.
- The `type` of a parameter can be `string`, `number`, `boolean`, `json` or `file`. `file` is a file in the workspace, and the value is its path in the program's current directory, for example `"sheet": { "type": "file", "description": "The spreadsheet to import" }`. It is not supported when forwarding to an MCP server.
- Parameters are limited to 100 KB and output to 10 MB. Write temporary files to `$TMPDIR`; they are deleted after the run.
- If the internal system uses a private CA, put the CA certificate in the directory of the tool and set the environment variable the program needs, for example `"env": { "NODE_EXTRA_CA_CERTS": "ca.crt" }`; `curl` uses `CURL_CA_BUNDLE`.

**Security**:

- Open only the operations you need. Avoid "run any command" or "request any path".
- Actions that change data have to be marked `write`. The platform cannot detect a wrong mark, so check it before merging.
- Escape parameters used in commands or queries, or limit their values with `options`.
- Use a separate credential for each tool, with the least access it needs.

## Enable it and grant access

After the PR is merged, the admins receive a card with the full declaration and program. Once approved, exactly what the card shows takes effect. If the files in the repository change again, they have to be confirmed again; until then the approved version stays in use.

| Available to | Meaning |
|---|---|
| All groups | Every enabled group and private chat can read |
| Only the groups named | Only the groups you choose |
| Sensitive | Only the groups you choose. Such groups keep no notes, cannot search the web and cannot open websites that are not connected |

Writing goes by the access of the requester:

- With long-term access it runs directly.
- Without it, the owner or an admin approves. The card lists all parameters or the complete command, and approval covers one run with exactly these. If a parameter or file changes, a new request is needed.

All admins are notified when anyone enables, changes or disables a tool.

## View and disable

"External tools" in the admin console lists every system by category with its state, the groups that can use it and its calls in the last 30 days, as well as the requests refused most often in the last 30 days, which helps decide what to connect next. Click the state to verify, disable or resume one, or "Remove" at the end of the row to remove it. Click the name to see its declaration and the requester, parameters, result and approval of each call. The page of a task shows its tool calls.

Or on the machine of the service:

```bash
team-harness tool                                        # list enabled tools
team-harness tool enable ./tools/order-api --for all     # enable a tool from a local directory
team-harness tool show order-api                         # show its declaration
team-harness tool for order-api --for feishu:oc_xxx      # let one group use it
team-harness grant feishu:on_xxx write tools/order-api   # grant long-term write access
team-harness tool off order-api                          # disable it at once; use on to resume
```

## Limits

- If a tool encodes a credential on purpose before printing it, the platform cannot recognize it. Check what the program does.
- Files passed to a tool are limited to 20 MB per call; directories, hidden files and absolute paths are not supported. A tool cannot write its result to a file in the sandbox. To download, write to standard output, for example `aws s3 cp s3://… - > a.csv`, which only works for text.
- Official command lines cannot be used interactively.
- Every call is a separate process without state, and results that keep streaming are not supported.

<!-- English version of docs/guides/tools.md at 0f0adbdf5749 -->
