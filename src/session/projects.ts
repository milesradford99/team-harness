// Creating projects without a remote (D-87): the agent's tool. Who created it and in which group is filled in by the
// service, and policy registers the access; what the agent says does not count.
import type { LocalProjects, TurnTool } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Turn } from './store.ts';

/** How many one turn may create at most: each is listed in every later thread. */
const MAX_NEW = 3;
const MAX_ABOUT = 80;

export const PROJECTS_GUIDE = `# New projects

To write a project from scratch that will be kept and has no repository yet, register it with create_project first, then clone it with the command it returns and work there. One-off scripts and drafts do not need this; keep them out of other projects' repositories.
Commit and push after each step, and make sure everything is pushed before you finish: changes that are not pushed exist only in this thread, where other threads cannot see them. If a push is refused, pull and merge first; never force-push.`;

export const PROJECT_TOOL: Omit<TurnTool, 'call'> = {
  name: 'create_project',
  description:
    'Registers a new project that has no remote repository and returns its git address. The service stores the code, and later threads get it automatically. Do not use this for a project that already has a repository.',
  input: {
    name: {
      type: 'string',
      description: 'The project name in lowercase letters, digits and hyphens, such as recon-tool',
    },
    about: {
      type: 'string',
      description: `One sentence on what it is for, at most ${MAX_ABOUT} characters. Other threads see it`,
    },
  },
};

export interface ProjectToolOptions {
  projects: LocalProjects;
  access: TopicAccess;
  store: SessionStore;
  replies: Replies;
}

export function projectTool({ projects, access, store, replies }: ProjectToolOptions, turn: Turn): TurnTool {
  let made = 0;
  const call = async (input: Record<string, unknown>) => {
    const name = String(input.name ?? '').trim();
    const about = String(input.about ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!about || [...about].length > MAX_ABOUT)
      throw new Error(`about must be one sentence of at most ${MAX_ABOUT} characters.`);
    if (made >= MAX_NEW) throw new Error(`At most ${MAX_NEW} new projects can be created in one round.`);
    const taken = new Error(
      `The name ${name} is taken, so choose another one. To change an existing project, look for it in projects/README.md.`,
    );
    const repo = await projects.create({ name, about, by: turn.commander });
    if (!repo) throw taken;
    // There is no waiting between the decision and the registration: first see whether this group counts as sensitive,
    // so that after registering it can certainly read its own project.
    const only = access.sensitive(turn);
    if (!access.claim(turn, repo.ref)) {
      projects.discard(name);
      throw taken;
    }
    made++;
    store.setRepos(turn.threadKey, [...(store.topic(turn.threadKey)?.repos ?? []), repo]);
    const who = only ? tr`readable only by this group` : tr`readable by all enabled groups`;
    replies.update(turn.replyId, (v) =>
      v.facts.push(tr`Created the project ${name}, ${who}. Owner: ${turn.commander.name}.`),
    );
    const open = only ? 'readable only by this group' : 'readable by all enabled groups';
    return `Registered, ${open}. When other members want to change it, that goes through approval automatically. Next, run: git clone ${repo.url} ${repo.dir} (ignore the warning about an empty repository). Write the code there, commit, then run git push -u origin HEAD. When telling others about it, use the address ${repo.url}; what git remote -v shows is temporary.`;
  };
  return { ...PROJECT_TOOL, call };
}
