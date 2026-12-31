// A skill that comes with the platform: adding and changing server-side tools (D-79). It is only loaded when needed and
// does not take up context in every turn.
import { tr } from '../lang/index.ts';
import { landed, submitStep } from './harness-submit.ts';

const NAME = 'team-harness-tools';
export const TOOL_SKILL_FILE = `.claude/skills/${NAME}/SKILL.md`;

/** What the admin console calls them: the agent tells people where to click. */
const PAGE = tr`External tools`;
const ADD = tr`Add a tool`;
const VERIFY = tr`Verify connection`;

export const toolSkill = (url: string) => `---
name: ${NAME}
description: Adds or changes server-side tools for the team, so that agents can reach databases, internal systems and MCP services or run fixed operations tasks. Use when someone asks for access to a system, such as "make it possible for you to query X", or when the existing tools are not enough.
---

# Connecting a system

For something the sandbox cannot do, take the first option in this order that works:

1. **Only a command-line tool or other software is missing**, without credentials: change \`env/setup.sh\` in the Harness repository, using the skill team-harness-environment.
2. **It can be added in the admin console**: Feishu Docs and Slack; Alibaba Cloud, AWS, Tencent Cloud and Volcengine; Prometheus and Grafana; PostgreSQL and MySQL. Ask an admin to click "${ADD}" under "${PAGE}" in the admin console and fill in the form. No code is needed.
3. **An HTTP API with a token in a request header, where the method and path show whether a request reads or writes**: write an access configuration, \`access/<system>.json\`, and the gateway adds the credential. With its official command line or SDK in the shared environment, it can be used directly in the sandbox.
4. **It has an official command line, but its requests need signing or do not use HTTP**: write a server-side tool that declares the command line under \`cli\`. You still type the command in the sandbox, and it runs on the server.
5. **There is an MCP service for it**: write a server-side tool that forwards to it with \`mcp\`.
6. **Anything else**: write a server-side tool with your own program, for example for the team's scripts, for SSH, or to open only a few fixed operations.

Prefer the vendor's official command line and the skills it comes with over wrapping the API again.

A server-side tool runs in its own sandbox outside yours. It gets the credentials it declares, and you only get its result. It lives in \`tools/<name>/\` in the Harness repository (${url}). ${landed(url)}, an admin reviews it, and it takes effect once they confirm.

## See what is already there

- \`th list\` and \`th search <keyword>\` show the tools that are enabled.
- Look at GitHub and GitLab pipelines directly with \`gh run\`, \`glab ci\` or their APIs. They do not need a tool.

## Writing one

\`tools/<name>/tool.json\`:

\`\`\`json
{
  "description": "Order backend: look up orders, close unpaid orders",
  "run": ["sh", "main.sh"],
  "keys": { "TOKEN": "order-api" },
  "connect": { "API": "orders.corp:443" },
  "actions": {
    "show": {
      "description": "Looks up an order and prints JSON",
      "access": "read",
      "input": { "id": { "type": "string", "description": "Order number" } }
    }
  }
}
\`\`\`

\`tools/<name>/main.sh\`:

\`\`\`sh
set -eu
case $1 in
  show) curl -fsS -H "authorization: Bearer $TOKEN" --get --data-urlencode "id=$ARG_ID" "https://$API_ADDR/orders" ;;
esac
\`\`\`

- \`description\`: one sentence on what is in it. Agents decide from it whether to use the tool, and people see it in the admin console, so write it in the team's language.
- \`keys\`: environment variable → name of the credential. Write only the name. An admin enters the value, so never ask anyone for it.
- \`connect\`: the \`host:port\` pairs it can connect to; everything else is blocked. \`"API": "orders.corp:443"\` gives the program three variables: \`API_ADDR\` is the original address, for HTTP programs; \`API_HOST\` and \`API_PORT\` are for programs that do not use HTTP, such as databases and SSH.
- \`actions\`: give the \`access\` of each. Whatever changes any data is \`write\`; if you are not sure, choose \`write\`. \`type\` is string, number, boolean, json or file. You can add \`options\` (the only values allowed) and \`"optional": true\`.
- With \`type\` file, the caller gives a relative path in the workspace and its content is sent along with the command. \`ARG_<name>\` is where the program can read it, relative to the current directory. At most 20 MB per call in total, without directories or hidden files.
- If an action works on different objects that need separate access, write \`"resource": "{parameter}"\` and list the allowed objects under \`resources\` at the top level.
- \`timeout\`: the most seconds one call may take, 60 by default and 600 at most.
- The program's last argument is the name of the action. Parameters are in \`ARG_<NAME IN CAPITALS>\` and in the JSON on standard input. Exit code 0 means success and standard output is the result. On failure, write the reason to standard error.
- The program uses commands that exist on the machine of the service and cannot install dependencies. For \`node\`, bundle dependencies into a single file.

## Using an official command line

Write \`cli\` instead of \`run\`, and leave out \`actions\`:

\`\`\`json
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
\`\`\`

- \`read\`: the commands that only read, compared word by word from the first word; \`*\` stands for anything within a word. All others count as writes, and an owner approves each one as a complete command.
- \`write\`: commands that look like reading but return secrets or change data.
- \`refuse\`: every parameter that can switch the identity, the address or the configuration file, or that takes other parameters from a file, such as \`--config\` and \`--cli-input-json\`. Workspace files named in the command are sent along, so any such parameter left out would bypass the two lists above. Read all of its global parameters first; the ones above are only an example.
- \`category\`: where the admin console shows it: chat, code (code platforms), cloud, monitor, database, public (public information) or internal (internal systems, the default). Access configurations can have it too.
- \`check\`: the command that runs when an admin clicks "${VERIFY}". It has to be a read.
- \`resources\`: if given, only commands whose first word is one of these are open, and each can be granted separately.
- The program has to be installed on the machine of the service. Or write \`"download": { "linux-x64": [{ "url": "…", "sha256": "…" }] }\`, and the service downloads it and verifies the checksum. Take the checksum from the official release page.

## Forwarding to an MCP service

Write \`"mcp": { "url": "https://…" }\` or \`"mcp": { "command": ["…"] }\` instead of \`run\`. Under \`actions\`, give only the names of the tools to open and their \`access\`; descriptions and parameters come from the MCP service. A credential written as \`"keys": { "TOKEN": "…" }\` is sent as a Bearer token. If the service only supports signing in with a browser, write \`"login": {}\` instead of \`TOKEN\`, and an admin signs in from the admin console once it is enabled. The address then has to use HTTPS, and if authorization runs on another domain, add that to \`connect\`.

## Requirements

- Open only the operations that are needed. An action such as "run any command" or "request any path" is too broad.
- Escape parameters before they go into a command, path or query, or limit their values with \`options\`.
- Keep output short. Print large amounts of data as CSV or one JSON object per line, which \`grep\` and \`jq\` handle well.
- Keep credentials out of files and out of the output.

## Checking and submitting

1. Check the declaration with \`th check <name> - < tools/<name>/tool.json\`.
2. Run the program with a made-up credential and parameters to confirm that parameters arrive and errors are reported, for example \`TOKEN=x API_ADDR=localhost ARG_ID=1 sh main.sh show\`. The real system cannot be reached from the sandbox.
3. ${submitStep(url, 'what it can do, which credential with which minimum permissions it needs, which actions write, and what you have not tried', 'someone has to review it')}
4. Tell the person who asked what happens next: ${landed(url).replace(/^A/, 'a')}, admins receive a card to confirm, and the credential is entered under "${PAGE}" in the admin console.

Admins use the admin console to make an existing tool available to a group and to disable tools.
`;
