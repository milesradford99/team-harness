// A skill that comes with the platform: how to change the install script of the shared environment (D-75). It is only
// loaded when needed and does not take up context in every turn.
import { tr } from '../lang/index.ts';
import { landed, submitStep } from './harness-submit.ts';

const NAME = 'team-harness-environment';
export const SKILL_FILE = `.claude/skills/${NAME}/SKILL.md`;

export const environmentSkill = ({ url, defaultSetup }: { url: string; defaultSetup: string }) => `---
name: ${NAME}
description: Changes env/setup.sh, the script that installs the team's shared environment. Use when someone wants to configure the shared environment, or wants every thread to have a certain tool or system setting.
---

# The install script of the shared environment

What the team's machine contains is decided by \`env/setup.sh\` on the default branch of the Harness repository (${url}). ${landed(url)}, it is built from scratch in the background, and new threads have it right away. If the repository has no such file, the default script at the end of this page is used.

## Settle what is needed

- The environment holds **the tools and settings this machine should have**, not the dependencies of the team's repositories. Troubleshooting tools that no repository uses can go in too.
- Change the existing script instead of writing a new one. If the repository has none, first add the default script below exactly as it is, then change that.
- Change only what the person asked for and keep the rest. If they did not say what they want, see which tools \`docs/\` and the team rules mention that the script lacks, give the reason for each, and let the team choose.
- Threads do not use tools installed on the host, so keep the common programming languages and command-line tools unless someone asks to remove them. The platform provides the agents and git, so they do not belong here.

## How to write the script

- It runs as root on a fresh Ubuntu 24.04, once from beginning to end, and cannot ask questions. The first line is \`set -euo pipefail\`.
- Any way of installing is fine, and it can change system settings. The platform has already run \`apt-get update\`.
- Pin versions. For downloaded programs, choose the file by \`dpkg --print-architecture\` (\`amd64\` or \`arm64\`).
- It can reach only public HTTP and HTTPS websites and has no credentials, so it cannot download from private repositories.
- Every thread can see the environment, so keep secrets, tokens and sensitive internal content out of it.
- Put environment variables in \`/etc/environment\` or \`~/.profile\`.
- Divide it into sections by purpose, each with a one-line comment on why it is needed.

## Submitting

1. Clone the Harness repository, or use the copy in the working directory if there is one. Create a branch from the default branch and change \`env/setup.sh\`.
2. Check the syntax with \`bash -n env/setup.sh\`. If the directory \`/.th\` exists, this thread already runs in the shared environment, so run the new lines once with \`sudo\` to confirm that they install. If it does not exist, do not run the script here.
3. ${submitStep(url, 'what you added and removed, why, and what you have and have not tried', 'the script affects every thread, so someone has to review it')}
4. If you cannot push or lack access, put the complete script in your answer and ask an admin to add it.

If a build fails, the previous one stays in use. The reason is shown by \`team-harness doctor\` and under "${tr`Configuration checks`}" in the admin console.

## Default script

\`\`\`bash
${defaultSetup}\`\`\`
`;
