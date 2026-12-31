// The template of the Harness repository: new repositories start with it, and template.ts brings earlier ones up to
// date.
// Laid out as a Claude Code plugin (D-36), so that members can install the same skills in Claude Code on their own
// machines.

import { tr } from '../lang/index.ts';
import { REPO_RULES_SKILL, REPO_RULES_SKILL_FILE, TEAM_RULES } from './default-rules.ts';
import { DEFAULT_SETUP, SETUP_FILE } from './default-setup.ts';
import { LOCAL_HARNESS } from './projects.ts';

export interface Template {
  /**
   * Add one with every change to the template (including the default setup script); existing repositories use it to see
   * whether to update, and test/contracts/template.test.ts checks it.
   */
  version: number;
  files: Record<string, string>;
}

/**
 * One kept on this machine has no pull requests, so the text says how it really works. Both versions of the text are
 * updated with the template.
 */
function readme(local: boolean): string {
  const how = local
    ? tr`Change them in the admin console, or have an agent change them with an admin's approval; they apply to new threads.`
    : tr`Change them through a PR; once merged, they apply to new threads.`;
  const once = local ? tr`Once pushed, ` : tr`Once merged, `;
  return tr`# Harness repository

The rules, skills and notes that Team Harness uses, maintained by the team together.

- \`AGENTS.md\`: team rules, which apply to every thread. ${how}
- \`skills/<name>/SKILL.md\`: skills, which describe the steps of a particular kind of work and are loaded when needed. One is included, with a template, for writing the \`AGENTS.md\` of a code repository.
- \`docs/\`: team documents, such as business background and processes. The working directory of every new thread has a copy, and all groups can see it.
- \`env/setup.sh\`: the install script of the shared environment. It already has common tools; add and remove as needed. It runs as root on Ubuntu. ${once}it is built in the background, and new threads then have the tools it installs. Do not put secrets in it.
- \`access/<name>.json\`: drafts of access configurations. ${once}an admin confirms them in the chat, and they take effect when approved.
- The \`memory\` branch: notes that agents collect while working. They are written automatically, so there is no need to edit them.

Permissions and Claude Code settings in this repository have no effect. Only admins set permissions, in the admin console.
`;
}

const FILES: Template['files'] = {
  'AGENTS.md': TEAM_RULES,
  'README.md': readme(false),
  [REPO_RULES_SKILL_FILE]: REPO_RULES_SKILL,
  [SETUP_FILE]: DEFAULT_SETUP,
  '.claude-plugin/plugin.json': `${JSON.stringify(
    {
      name: 'team-harness-shared',
      version: '0.1.0',
      description: tr`Skills shared by the team`,
      author: { name: 'team' },
    },
    null,
    2,
  )}\n`,
};

export const TEMPLATE: Template = { version: 1, files: FILES };

export const templateFor = (url: string): Template =>
  url === LOCAL_HARNESS ? { ...TEMPLATE, files: { ...FILES, 'README.md': readme(true) } } : TEMPLATE;
