// What a turn gives the agent: descriptions, tools, repositories and notes. The front, tasks on the server and tasks
// moved to a member's computer each have their own.
import type { Executor, HistoryMessage, LocalProjects, ToolIndex, TurnRequest, TurnTool } from '../contracts/index.ts';
import type { TopicAccess } from './access.ts';
import type { FrontInput } from './front-prompt.ts';
import { PRIVATE_NOTES, type TopicNotes, type TurnOutput } from './notes.ts';
import { PROJECTS_GUIDE, projectTool } from './projects.ts';
import type { Replies } from './replies.ts';
import type { SessionStore, Topic, Turn } from './store.ts';
import type { Extra } from './task-side.ts';
import type { TopicRepos } from './topic-repos.ts';
import type { Waits } from './waits.ts';

export interface TurnSetupOptions {
  store: SessionStore;
  replies: Replies;
  access: TopicAccess;
  repos: TopicRepos;
  notes: () => TopicNotes | undefined;
  waits: Waits;
  /** The tools for scheduling tasks; missing in a turn where nobody is speaking (D-101). */
  scheduling: (turn: Turn) => TurnTool[];
  /** The list of server-side tools (D-79). */
  toolIndex: ToolIndex;
  /** Projects without a remote are kept by the service (D-87). */
  projects: LocalProjects;
}

/** How the front and tasks differ (front.ts). */
export interface Role {
  guide: string;
  tools: TurnTool[];
  prompt: (i: Omit<FrontInput, 'tasks'>) => string;
  /** The part of what it says that is shown. */
  said: (text: string) => string;
  writing: (text: string) => string;
  /** Which other messages' attachments to fetch. */
  also: HistoryMessage[];
}

/** Needed because notes are placed into the session at the start. */
export interface Opening {
  turn: Turn;
  topic: Topic | undefined;
  prompt: string;
  out: TurnOutput;
}

type Setup = Partial<TurnRequest>;

export class TurnSetup {
  readonly #o: TurnSetupOptions;

  constructor(o: TurnSetupOptions) {
    this.#o = o;
  }

  /** The front: read-only, with the latest repositories every turn (D-69). */
  async front(s: Opening, role: Role, { canReadOnly }: Executor): Promise<Setup> {
    return {
      tools: [...role.tools, ...this.#o.scheduling(s.turn)],
      webSearch: false,
      readTools: true,
      readOnly: canReadOnly,
      repos: await this.#o.repos.latest(s.turn),
      ...this.#guide(s.turn, [role.guide], true),
      ...(await this.#notes(s)),
    };
  }

  /** Tasks and threads on the service's own machine. look: without the tools that start or create something. */
  async here(s: Opening, extra: Extra | undefined, more: TurnTool[], look: boolean): Promise<Setup> {
    const { access, repos, toolIndex, waits, scheduling } = this.#o;
    const { turn } = s;
    const { thread } = turn;
    return {
      tools: [
        ...[waits.tool(turn), ...(look ? [] : [...waits.jobs.tools(turn), projectTool(this.#o, turn)])],
        ...[...scheduling(turn), ...(extra?.tools ?? []), ...more],
      ],
      webSearch: !access.sensitive(turn),
      repos: await repos.repos(turn),
      ...this.#guide(turn, [extra?.guide, PROJECTS_GUIDE, thread.private ? PRIVATE_NOTES : undefined], false),
      commands: toolIndex.commands(access.group(thread), thread.bot),
      ...(await this.#notes(s)),
    };
  }

  /**
   * A task moved entirely to a member's computer: it gets none of the team's repositories, notes, rules or server-side
   * tools (D-85).
   */
  away(turn: Turn, extra: Extra | undefined, chat?: TurnTool): Setup {
    return {
      tools: [this.#o.waits.tool(turn), ...(extra?.tools ?? []), ...(chat ? [chat] : [])],
      webSearch: !this.#o.access.sensitive(turn),
      ...(extra && { guide: extra.guide }),
    };
  }

  /** After the system prompt: the role description and the server-side tools this group can use. */
  #guide({ sessionKey, thread }: Turn, own: (string | undefined)[], look: boolean) {
    const { access, toolIndex } = this.#o;
    const tools = toolIndex.guide(sessionKey, access.group(thread), { look, bot: thread.bot });
    const guide = [...own, tools].filter(Boolean).join('\n\n');
    return guide ? { guide } : {};
  }

  async #notes({ turn, topic, prompt, out }: Opening) {
    const notes = this.#o.notes();
    return notes ? await notes.open(turn, !!topic?.agentSessionId && !topic.recycled, prompt, out) : {};
  }
}
