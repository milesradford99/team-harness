// Everything the service writes for agents: system prompts, what goes with each turn, tools, skills (D-84). Taken
// straight from the code, never written by hand a second time.
// It is packed into dist/prompts.<language>.json for the "Prompts" page of the admin console; npm run docs:prompts uses it
// too (prompts-page.ts).
// A piece that is not listed here fails test/contracts/prompts.test.ts, and any scenario that reaches it
// (test/support/prompt-doc.ts).
// How to write and change prompts, and when changes take effect, is in docs/prompts/README.md. The prompts are in
// English; titles and explanations are for people and follow the language of the interface.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Piece, Section } from '../src/brain/prompts/catalog.ts';
import { TEAM_RULES } from '../src/config/default-rules.ts';
import { LOCAL_HARNESS } from '../src/config/projects.ts';
import type { HistoryMessage } from '../src/contracts/index.ts';
import { reachGuide } from '../src/executor/computer-tools.ts';
import { takeDenials } from '../src/executor/denials.ts';
import { docsText } from '../src/executor/harness-submit.ts';
import { memoryGuide, REPO_RULES } from '../src/executor/missing-guide.ts';
import { computerGuide } from '../src/executor/on-computer.ts';
import { OUT_BESIDE, outboxGuide } from '../src/executor/outbox.ts';
import { repoGuide } from '../src/executor/place-repos.ts';
import { TALK } from '../src/executor/progress.ts';
import { SNAPSHOT_GUIDE } from '../src/executor/snapshot-view.ts';
import { TEAM_GUIDE } from '../src/executor/team-commands.ts';
import { GUIDE } from '../src/memory/guide.ts';
import { promptWithContext } from '../src/session/context.ts';
import { computerGuide as frontComputer, frontGuide } from '../src/session/front-guide.ts';
import { messagePrompt, noticePrompt, withBrief } from '../src/session/front-prompt.ts';
import { PRIVATE_NOTES } from '../src/session/notes.ts';
import { problemBrief } from '../src/session/problem-guide.ts';
import { PROJECTS_GUIDE } from '../src/session/projects.ts';
import { answerPrompt } from '../src/session/questions.ts';
import { runBrief } from '../src/session/schedule-guide.ts';
import { supplement } from '../src/session/supplement.ts';
import { taskGuide } from '../src/session/task-guide.ts';
import { guideText } from '../src/tools/catalog.ts';
import { systemText } from '../src/tools/index.ts';
import type { Tool } from '../src/tools/manifest.ts';
import { ROOT, walk } from './governance/lib.ts';
import { SKILLS, say, TOOL_LIST } from './prompts-tools.ts';

/**
 * Everything the service inserts into a conversation starts with this, so that the agent can tell who is speaking
 * and it can be found here.
 */
const MARK = '(Team Harness) ';

// ---- System prompts ----

const repo = [{ dir: '‹directory›', ref: { system: '‹platform›', name: '‹repository›' } }] as Parameters<
  typeof repoGuide
>[0];
const TOOLS = [
  { name: '‹tool›', description: '‹description›', actions: { '‹action›': { access: 'read' } }, resources: [] },
] as unknown as Tool[];

const computer = {
  ...{ name: '‹computer›', system: '‹system›', home: '‹home directory›', dir: '‹working directory›' },
  driver: { command: '', args: [] },
};

const FRONT: Piece[] = [
  {
    title: say('Role (group)', '角色说明（群）'),
    from: 'src/session/front-guide.ts',
    when: say('The main chat of a group.', '群的主聊天。'),
    text: frontGuide(false),
  },
  {
    title: say('Role (private chat)', '角色说明（私聊）'),
    from: 'src/session/front-guide.ts',
    when: say('Private chats. Only the first paragraph differs.', '私聊，只有第一段不同。'),
    text: frontGuide(true).split('\n')[0] ?? '',
  },
  {
    title: say('Their computer', '他的电脑'),
    from: 'src/session/front-guide.ts',
    when: say(
      'Private chats, if connecting computers is enabled; placed before "Boundaries".',
      '私聊，启用了连接电脑时，放在“边界”之前。',
    ),
    text: frontComputer('moves', true),
  },
  {
    title: say('Their computer (the last lines that differ in a group)', '他的电脑（群里不同的最后几行）'),
    from: 'src/session/front-guide.ts',
    when: say(
      'Groups that cannot read sensitive repositories, if connecting computers is enabled; replaces the last lines above.',
      '启用了连接电脑、不能读敏感仓库的群，代替上面最后几行。',
    ),
    text: frontComputer('moves', false).split('\n').slice(8).join('\n'),
  },
  {
    title: say('Their computer (the line that differs in direct mode)', '他的电脑（直连模式中不同的一行）'),
    from: 'src/session/front-guide.ts',
    when: say('The bot is in direct mode; replaces the second item above.', '机器人是直连的，代替上面第二条。'),
    text: frontComputer('reaches', true).split('\n')[5] ?? '',
  },
  {
    title: say('Server-side tools (main chat)', '服务端工具（主聊天）'),
    from: 'src/tools/catalog.ts',
    when: say('If the group has server-side tools available.', '这个群有可用的服务端工具时。'),
    text: guideText(TOOLS, true),
  },
  {
    title: say('Repositories (main chat)', '放好的仓库（主聊天）'),
    from: 'src/executor/place-repos.ts',
    when: say("If the group can read the team's repositories.", '这个群能读业务仓库时。'),
    text: repoGuide(repo, true),
  },
];

const TASK: Piece[] = [
  {
    title: say('Answering in the group', '在群里回答'),
    from: 'src/executor/progress.ts',
    when: say('Always.', '总是有。'),
    text: TALK,
  },
  {
    title: say('Sending files', '发文件'),
    from: 'src/executor/outbox.ts',
    when: say('Always.', '总是有。'),
    text: outboxGuide(OUT_BESIDE),
  },
  {
    title: say('Sending files (full path)', '发文件（写完整路径）'),
    from: 'src/executor/outbox.ts',
    when: say(
      "Working in a chosen directory or on a member's computer; replaces the one above.",
      '在指定的目录或者成员的电脑上做，代替上面一段。',
    ),
    text: outboxGuide('‹session directory›/out'),
  },
  {
    title: say('Background task', '后台任务'),
    from: 'src/session/task-guide.ts',
    when: say('Tasks started from the main chat.', '主聊天派出的任务。'),
    text: taskGuide(),
  },
  {
    title: say('Notes in a private chat', '私聊里的笔记'),
    from: 'src/session/notes.ts',
    when: say('Tasks started from a private chat.', '私聊派出的任务。'),
    text: PRIVATE_NOTES,
  },
  {
    title: say('Connected systems', '业务系统'),
    from: 'src/tools/index.ts',
    when: say(
      'If the group can read systems connected through the gateway; the main chat has it too.',
      '这个群能读网关接入的系统时，主聊天也有。',
    ),
    text: systemText(['‹system›: ‹description›']),
  },
  {
    title: say('Server-side tools', '服务端工具'),
    from: 'src/tools/catalog.ts',
    when: say('If server-side tools are available.', '有可用的服务端工具时。'),
    text: guideText(TOOLS, false),
  },
  {
    title: say('Team memory', '团队记忆'),
    from: 'src/memory/guide.ts',
    when: say('If a Harness repository is connected.', '接入了 Harness 仓库时。'),
    text: GUIDE,
  },
  {
    title: say('Repositories', '放好的仓库'),
    from: 'src/executor/place-repos.ts',
    when: say("If the team's repositories can be read.", '能读业务仓库时。'),
    text: repoGuide(repo),
  },
  {
    title: say('New projects', '新建项目'),
    from: 'src/session/projects.ts',
    when: say('Always.', '总是有。'),
    text: PROJECTS_GUIDE,
  },
  {
    title: say('Team documents', '团队资料'),
    from: 'src/executor/harness-submit.ts',
    when: say(
      'If the Harness repository has docs/; the main chat has it too.',
      'Harness 仓库有 docs/ 时，主聊天也有。',
    ),
    text: docsText('docs', '‹Harness repository›'),
  },
  {
    title: say('Team documents (Harness repository kept on this machine)', '团队资料（Harness 仓库存在本机）'),
    from: 'src/executor/harness-submit.ts',
    when: say('As above; replaces the one above.', '同上，换掉上面那一段。'),
    text: docsText('docs', LOCAL_HARNESS),
  },
  {
    title: say('This machine', '这台机器'),
    from: 'src/executor/snapshot-view.ts',
    when: say('In sandbox mode, if the shared environment is in use.', '沙箱模式用上了共用环境时。'),
    text: SNAPSHOT_GUIDE,
  },
  {
    title: say('This machine (direct mode)', '这台机器（直连模式）'),
    from: 'src/executor/team-commands.ts',
    when: say(
      'In direct mode, if the shared environment is in use; replaces the one above.',
      '直连模式用上了共用环境时，换掉上面那一段。',
    ),
    text: TEAM_GUIDE,
  },
  {
    title: say('This computer', '这台电脑'),
    from: 'src/executor/on-computer.ts',
    when: say(
      'Tasks done on a member\'s own computer. They only have this, "Answering in the group", "Sending files" and "Background task".',
      '在成员自己的电脑上做的任务。只有这一段、“在群里回答”、“发文件”和“后台任务”，其余都没有。',
    ),
    text: computerGuide(computer),
  },
  {
    title: say('This computer (a line that is sometimes added or differs)', '这台电脑（有时多出或不同的一行）'),
    from: 'src/executor/on-computer.ts',
    when: say(
      'The first line is only there on macOS. The second replaces the lines about operating the screen if the screen component is not installed.',
      '第一行只在 macOS 上有；第二行在界面组件没有装上时，代替操作界面的几行。',
    ),
    text: [
      { ...computer, system: 'macOS' },
      { ...computer, driver: undefined },
    ]
      .map((c) => computerGuide(c).split('\n').at(-1))
      .join('\n'),
  },
  {
    title: say("The requester's computer (direct mode)", '他的电脑（直连模式）'),
    from: 'src/executor/computer-tools.ts',
    when: say(
      "Tasks in direct mode that use a member's computer; follows the other parts. The lines without the screen component and for macOS are the same as above.",
      '直连模式中使用成员电脑的任务，接在别的说明后面。没有界面组件、macOS 上多出的一行和上面一样。',
    ),
    text: reachGuide(computer, true),
  },
];

const MISSING: Piece[] = [
  {
    title: say('The rule files of repositories', '仓库的规则文件'),
    from: 'src/executor/missing-guide.ts',
    when: say("If the team's repositories can be read.", '能读业务仓库时。'),
    text: REPO_RULES,
  },
  {
    title: say('How to use memory', '怎么用记忆'),
    from: 'src/executor/missing-guide.ts',
    when: say(
      'If a Harness repository is connected. The main chat only has the first two lines and the index.',
      '接入了 Harness 仓库时。主聊天只有前两行和索引。',
    ),
    text: `${memoryGuide('‹notes directory›', '‹index›')}\n${memoryGuide('‹notes directory›', '', true).split('\n')[1]}`,
  },
];

const LAST: Piece[] = [
  {
    title: say("The group's instructions", '群的补充说明'),
    from: 'src/session/supplement.ts',
    when: say(
      'Groups that have them, in the main chat, threads and tasks. In Feishu they are the group announcement.',
      '有补充说明的群，主聊天、话题和任务都有。飞书群组的补充说明就是群公告。',
    ),
    text: supplement('‹instructions›', undefined).system,
  },
];

// ---- What goes with each turn ----

const HAD = { prompt: '', known: 'earlier' };

const who = { channel: 'x', id: 'x', name: '‹requester›' };
const said = (text: string, id = '1'): HistoryMessage => ({
  ...{ id, text, sender: { ...who, name: '‹speaker›' }, fromBrain: false, mentionsBrain: false },
  at: new Date(2026, 0, 1).getTime(),
});
const files = new Map([['m', ['‹attachment›']]]);
const task = {
  id: 3,
  title: '‹task name›',
  owner: '‹requester›',
  status: '‹status›',
  steps: ['‹step›'],
  said: '‹latest conclusion›',
};
const computers = [{ id: '1', name: '‹computer›', system: 'macOS', online: true, always: true }];
const day = new Date(2026, 0, 1).getTime();
const { steps: _, said: __, ...line } = task;
const entry = { ...line, bot: '‹the bot that runs it›', rounds: 2, at: day, ran: day, pr: '‹pull request URL›' };
const round = { id: 9, task: 3, title: '‹task name›', at: day, from: 'said directly in the thread' };
const changed = {
  status: '‹status›',
  before: '‹status seen last›',
  said: '‹conclusion›',
  note: '‹whether the requester knows›',
};
const changes = {
  rounds: [{ ...round, words: ['[‹speaker›] ‹what was said in the thread›'], ...changed }],
  earlier: [{ task: 2, title: '‹name of an older task›', rounds: 2 }],
};
const around = { tasks: [entry], older: 1, changes };
const input = { chat: [said('‹a message that does not mention the bot›')], omitted: 1, files, ...around, computers };
const bare = { ...input, chat: [], tasks: [], older: 0, changes: undefined, computers: undefined };
const notice = { line: task, details: ['‹what it waits for›'], questions: undefined };

const TURNS: Piece[] = [
  {
    title: say('Main chat: someone speaks', '主聊天：有人说话'),
    from: 'src/session/front-prompt.ts',
    when: say(
      'A command in the main chat. <quoted> is added if it quotes a message. <task_changes> is only there if tasks have changes the main chat has not seen, also for the two below. A task only has bot if another bot runs it. <computers> is only there if connecting computers is enabled, and not in groups that can read sensitive repositories.',
      '主聊天里的一条命令。引用了消息时另有 <quoted>；<task_changes> 只在任务有主聊天还没看过的变化时有，下面两种也一样；任务的 bot 只在由另一个机器人执行时有；<computers> 只在启用了连接电脑时有，能读敏感仓库的群没有。',
    ),
    text: messagePrompt(input, { id: 'm', from: who, text: '‹original message›' }),
  },
  {
    title: say('Main chat: a task asks a question', '主聊天：任务提问'),
    from: 'src/session/front-prompt.ts',
    when: say('A task has stopped for an answer.', '任务停下来等回答。'),
    text: noticePrompt(
      bare,
      {
        ...notice,
        questions: [{ question: '‹question›', options: [{ label: '‹option›', description: '‹description›' }] }],
      },
      '‹original message›',
    ),
  },
  {
    title: say('Main chat: a task has a result', '主聊天：任务有结果'),
    from: 'src/session/front-prompt.ts',
    when: say('A task has finished, failed, or is waiting for someone.', '任务做完、没做成，或者在等人。'),
    text: noticePrompt(bare, notice, '‹original message›'),
  },
  {
    title: say('Task: a message from the main chat', '任务：主聊天派来的话'),
    from: 'src/session/front-prompt.ts',
    when: say('The main chat starts a task or passes a message on to one.', '主聊天新开任务，或者转进已有的任务。'),
    text: withBrief(
      {
        chat: [said('‹a message in the main chat›')],
        note: '‹note from the main chat›',
        earlier: new Date(2026, 0, 1).getTime(),
      },
      files,
      '‹original message›',
    ),
  },
  {
    title: say('A run of a scheduled task', '定时任务的一次运行'),
    from: 'src/session/schedule-guide.ts',
    when: say(
      'Placed before what the requester confirmed, when a run starts by itself. The line about only wanting a message when there is something new is there if they chose that. <last_result> is there if the last run had a conclusion.',
      '到点自动开始时，放在发起人确认过的内容前面。“只想在有新内容时收到消息”一行只在他选了有新内容才发送时有；<last_result> 在有上一次的结论时有。',
    ),
    text: `${runBrief({ title: '‹name›', planned: '‹planned time›', now: '‹current time›', quiet: true, messages: [], last: { at: '‹time›', said: '‹last conclusion›' } })}\n\n‹what the requester confirmed›`,
  },
  {
    title: say('A run of a scheduled task, started by a message', '定时任务的一次运行，由消息触发'),
    from: 'src/session/schedule-guide.ts',
    when: say(
      'The same place, when a matching message in the group started it (D-135). More that arrive during the run come with one sentence that says so.',
      '位置相同，由群里匹配的消息触发时（D-135）。运行中又收到的，前面加一句说明。',
    ),
    text: `${runBrief({ title: '‹name›', planned: '', now: '‹current time›', quiet: false, messages: [{ message: 'm', sender: '‹sender›', text: '‹message›', at: new Date(2026, 0, 1).getTime() }], last: undefined })}\n\n‹what the requester confirmed›`,
  },
  {
    title: say("The task that analyzes the service's problems", '分析运行问题的任务'),
    from: 'src/session/problem-guide.ts',
    when: say(
      'Placed before what the admin confirmed, once per conversation (D-136).',
      '放在管理员确认过的内容前面，每个对话一次（D-136）。',
    ),
    text: `${problemBrief('‹problems›')}\n\n‹what the admin confirmed›`,
  },
  {
    title: say('Thread: new messages since the last round', '话题：上一轮之后的新消息'),
    from: 'src/session/context.ts',
    when: say(
      'If the thread has messages that do not mention the bot; placed before and after the command.',
      '话题里有没 @ 机器人的消息时，放在命令前后。',
    ),
    text: promptWithContext(
      {
        messages: [said('‹a message before the command›'), said('', 'm'), said('‹a message after the command›', '2')],
        cursor: undefined,
        omitted: 0,
      },
      'm',
      who,
      '‹original message›',
    ),
  },
  {
    title: say("The group's instructions changed", '群的补充说明有变化'),
    from: 'src/session/supplement.ts',
    when: say(
      'Once before the next message of a session that has an earlier version: when they change, and when they are removed.',
      '会话里是旧内容时，放在下一条消息前面，只说一次：修改时，以及清空时。',
    ),
    text: [supplement('‹instructions›', HAD), supplement('', HAD)].map((s) => s.news.trim()).join('\n\n'),
  },
  {
    title: say('A question was answered', '回答了提问'),
    from: 'src/session/questions.ts',
    when: say(
      'The command of the next round, once the requester has chosen on the card.',
      '发起人在卡片上选完，作为下一轮的命令。',
    ),
    text: answerPrompt({ questions: [1, 2, 3].map((n) => ({ question: `‹question ${n}›`, options: [] })) }, [
      { chosen: ['‹option›'], words: '' },
      { chosen: ['‹option›'], words: '‹words›' },
      { chosen: [], words: '‹words›' },
    ]),
  },
  {
    title: say('The gateway refused a request', '请求被网关拒绝'),
    from: 'src/executor/denials.ts',
    when: say(
      'Added to the conversation by a hook after a batch of tool calls.',
      '一批工具调用结束后，由 hook 补进对话。',
    ),
    text: takeDenials(['‹method› ‹address›: ‹reason›']) ?? '',
  },
];

/** From the quote or bracket at `at` to the one that matches it. Knows strings and the `${}` of templates. */
function until(code: string, at: number): number {
  const open = code[at] as string;
  const close = { '[': ']', '(': ')', '{': '}' }[open];
  for (let i = at + 1; i < code.length; i++) {
    const c = code[i] as string;
    if (!close) {
      if (c === '\\') i++;
      else if (c === open) return i;
      else if (open === '`' && c === '$' && code[i + 1] === '{') i = until(code, i + 1);
    } else if (c === close) return i;
    else if ('\'"`[({'.includes(c)) i = until(code, i);
  }
  throw new Error(`No match for ${open}`);
}

/**
 * Every piece in the source that starts with MARK, exactly as written; for an array, all of it. New ones need no
 * registration.
 */
function inserted(): Piece[] {
  const out: Piece[] = [];
  for (const from of walk([]).filter((f) => /^src\/.+(?<!\.test)\.ts$/.test(f) && !f.startsWith('src/brain/web/'))) {
    const code = readFileSync(join(ROOT, from), 'utf8');
    for (let at = code.indexOf(MARK); at >= 0; at = code.indexOf(MARK, at + 1)) {
      const quote = at - 1;
      if (!'\'"`'.includes(code[quote] ?? ' ')) throw new Error(`${from}: "${MARK}" should start a piece of text`);
      const before = code.slice(0, quote).trimEnd();
      const start = before.endsWith('[') ? before.length - 1 : quote;
      const text = code.slice(start, until(code, start) + 1);
      const indent = Math.min(...[...text.matchAll(/\n( *)\S/g)].map((m) => (m[1] ?? '').length));
      const shown = Number.isFinite(indent) ? text.replaceAll(`\n${' '.repeat(indent)}`, '\n') : text;
      const [says = ''] = code.slice(at + MARK.length).split(/['`\n]|\$\{/);
      out.push({
        title: says.length > 40 ? `${says.slice(0, 40)}…` : says || from.split('/').at(-1) || from,
        from,
        when: '',
        text: shown,
      });
    }
  }
  return out;
}

/** In the order agents receive them. */
export const catalog = (): Section[] => [
  {
    ...{ name: say('System prompt of the main chat', '主聊天的系统提示'), kind: 'system', list: FRONT },
    note: say(
      "Private chats and the main chat of ordinary groups. This is all of it; the agent's own system prompt is not used.",
      '私聊和普通群的主聊天。以下就是全部，不使用智能体自带的系统提示。',
    ),
  },
  {
    ...{
      name: say('System prompt of background tasks and threads', '后台任务和话题的系统提示'),
      kind: 'system',
      list: TASK,
    },
    note: say(
      "Threads and background tasks started from the main chat. In this order, after the agent's own system prompt.",
      '话题和主聊天派出的后台任务，按顺序接在智能体自带的系统提示后面。',
    ),
  },
  {
    ...{
      name: say('System prompt for Pi and Antigravity only', '只给 Pi 和 Antigravity 的系统提示'),
      kind: 'system',
      list: MISSING,
    },
    note: say(
      'Claude Code has both of these built in, and they do not. Follows the parts above; the main chat has it too.',
      'Claude Code 自带这两样，它们没有。接在上面的内容后面，主聊天也有。',
    ),
  },
  {
    ...{ name: say('At the very end', '最后面'), kind: 'system', list: LAST },
    note: say(
      'Every agent has it after everything above. It stays the same while the prompt cache lasts.',
      '所有智能体都放在以上内容之后，提示词缓存有效期间保持不变。',
    ),
  },
  {
    ...{ name: say('Team rules', '团队规则'), kind: 'rules' },
    note: say(
      'AGENTS.md of the Harness repository, written to the session directory, where the agent reads it as project instructions. Direct mode working in a chosen directory cannot read it there, so it goes at the very start of the system prompt.',
      'Harness 仓库的 AGENTS.md，写进会话目录，由智能体当作项目说明读取。在指定目录工作的直连模式读不到，改为放在系统提示最前面。',
    ),
    list: [
      {
        ...{
          title: say('The default template of AGENTS.md', 'AGENTS.md 的默认模板'),
          from: 'src/config/default-rules.ts',
          text: TEAM_RULES,
        },
        when: say(
          'If a Harness repository is connected. The team can change it.',
          '接入 Harness 仓库时。团队可以修改。',
        ),
      },
    ],
  },
  {
    name: say('What each round starts with', '每一轮开始时的内容'),
    kind: 'turn',
    note: say(
      'Varies with the source and the situation. The text outside ‹› is fixed.',
      '按来源和情况各不相同，‹› 以外的文字是固定的。',
    ),
    list: TURNS,
  },
  {
    ...{ name: say('Messages the service inserts', '服务插入的消息'), kind: 'turn', list: inserted() },
    note: say(
      `They start with "${MARK.trim()}" and are listed exactly as in the code.`,
      `以“${MARK.trim()}”开头，按源码原样列出。`,
    ),
  },
  {
    ...{ name: say('Tools', '工具'), kind: 'tool', list: TOOL_LIST },
    note: say(
      "Only those the service adds, each with its description followed by its parameters. The descriptions of the agent's own tools are not changed; some of those tools are turned off.",
      '只列服务另外提供的，说明后面是参数。智能体自带的工具不改说明，只关闭一部分。',
    ),
  },
  {
    ...{ name: say('Skills', '技能'), kind: 'skill', list: SKILLS },
    note: say(
      'Only the name and description are always in the context; the text is loaded when needed. The main chat does not have these skills.',
      '只有名称和说明常驻上下文，正文用到时才加载。主聊天没有这些技能。',
    ),
  },
];
