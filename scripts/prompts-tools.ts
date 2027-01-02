import type { Piece } from '../src/brain/prompts/catalog.ts';
import { REPO_RULES_SKILL, REPO_RULES_SKILL_FILE } from '../src/config/default-rules.ts';
import { LOCAL_HARNESS } from '../src/config/projects.ts';
import type { ToolField } from '../src/contracts/index.ts';
import { searchTools } from '../src/executor/antigravity-tools.ts';
import { COMPUTER_ACTIONS } from '../src/executor/computer-tools.ts';
import { environmentSkill, SKILL_FILE } from '../src/executor/environment-skill.ts';
import { submitStep } from '../src/executor/harness-submit.ts';
import { LOCAL_SKILL, LOCAL_SKILL_FILE } from '../src/executor/local-skill.ts';
import { ASK_TOOL } from '../src/executor/pi-ask.ts';
import { TOOL_SKILL_FILE, toolSkill } from '../src/executor/tool-skill.ts';
import { language } from '../src/lang/index.ts';
import { BACKGROUND_TOOLS } from '../src/session/background-guide.ts';
import { THREAD_CHAT_TOOL } from '../src/session/chat-reader.ts';
import { COMPUTER_FIELD, COMPUTER_TOOLS, FRONT_TOOLS, LOOKUP_TOOLS, USE_COMPUTER } from '../src/session/front-guide.ts';
import { PAST_TOOL } from '../src/session/past-reader.ts';
import { REPORT_TOOL } from '../src/session/problem-guide.ts';
import { PROJECT_TOOL } from '../src/session/projects.ts';
import { ON_COMPUTER } from '../src/session/schedule-computers.ts';
import { SCHEDULE_TOOLS } from '../src/session/schedule-guide.ts';
import { TASK_TOOLS } from '../src/session/task-guide.ts';
import { WAIT_TOOL } from '../src/session/waits.ts';

/** Titles and explanations are for people, so they follow the language of the interface. */
export const say = (en: string, zh: string) => (language === 'zh' ? zh : en);

// ---- Tools ----

type Named = { name: string; description: string; input: Record<string, ToolField> };
const KIND = { string: say('text', '文本'), number: say('number', '数字') };
const COMMA = say(', ', '，');

const field = ([name, f]: [string, ToolField]) =>
  `- ${name} (${[KIND[f.type], f.optional && say('optional', '可以不填'), f.options && say(`one of ${f.options.join(', ')}`, `只能是 ${f.options.join('、')}`)].filter(Boolean).join(COMMA)}): ${f.description}`;
const tool = (from: string, when: string, { name, description, input: fields }: Named): Piece => ({
  ...{ title: name, from, when },
  text: [description, Object.entries(fields).map(field).join('\n')].filter(Boolean).join('\n\n'),
});
const tools = (from: string, when: string, all: Record<string, Omit<Named, 'name'>>) =>
  Object.entries(all).map(([name, t]) => tool(from, when, { name, ...t }));

const askFields = ASK_TOOL.parameters.properties.questions.items.properties;
const ask: Piece = {
  title: ASK_TOOL.name,
  from: 'src/executor/pi-ask.ts',
  when: say(
    'Only for Pi, in tasks and threads. Claude Code uses its own AskUserQuestion, and Antigravity its own ask_question.',
    '只给 Pi，任务和话题都有。Claude Code 用自带的 AskUserQuestion，Antigravity 用自带的 ask_question。',
  ),
  text: [
    ASK_TOOL.description,
    '',
    `- questions (${say('1 to 4', '1 到 4 个')}): ${ASK_TOOL.parameters.properties.questions.description}`,
    `- question: ${askFields.question.description}`,
    `- options: ${askFields.options.description}`,
    ...Object.entries(askFields.options.items.properties).map(([k, v]) => `- options.${k}: ${v.description}`),
    `- multiSelect: ${askFields.multiSelect.description}`,
  ].join('\n'),
};

const { start_task: start } = FRONT_TOOLS;
export const TOOL_LIST: Piece[] = [
  ...tools('src/session/front-guide.ts', say('The main chat.', '主聊天。'), { ...FRONT_TOOLS, ...LOOKUP_TOOLS }),
  tool(
    'src/session/front-guide.ts',
    say(
      'The main chat, if connecting computers is enabled and the group cannot read sensitive repositories; replaces the one above and has one more parameter.',
      '主聊天，启用了连接电脑、群不能读敏感仓库时，代替上面那一个，多一个参数。',
    ),
    {
      ...{ name: 'start_task', ...start },
      input: { ...start.input, computer: COMPUTER_FIELD },
    },
  ),
  ...tools(
    'src/session/front-guide.ts',
    say('The main chat, in private chats if connecting computers is enabled.', '主聊天，私聊中启用了连接电脑时。'),
    COMPUTER_TOOLS,
  ),
  tool(
    'src/session/front-guide.ts',
    say(
      'Threads in topic groups, if connecting computers is enabled and the group cannot read sensitive repositories.',
      '话题群里的话题，启用了连接电脑、群不能读敏感仓库时。',
    ),
    { name: 'use_computer', ...USE_COMPUTER },
  ),
  ...tools('src/session/task-guide.ts', say('Tasks started from the main chat.', '主聊天派出的任务。'), TASK_TOOLS),
  tool(
    'src/session/chat-reader.ts',
    say('Threads in topic groups and runs of scheduled tasks.', '话题群里的话题和定时任务运行的话题。'),
    THREAD_CHAT_TOOL,
  ),
  tool('src/session/waits.ts', say('All tasks and threads.', '所有任务和话题。'), WAIT_TOOL),
  tool('src/session/projects.ts', say('All tasks and threads.', '所有任务和话题。'), PROJECT_TOOL),
  tool(
    'src/session/past-reader.ts',
    say('Tasks and threads in which a new conversation was started.', '换过新对话的任务和话题。'),
    PAST_TOOL,
  ),
  tool(
    'src/session/problem-guide.ts',
    say("The task that analyzes the service's problems.", '分析运行问题的任务。'),
    REPORT_TOOL,
  ),
  ...Object.values(BACKGROUND_TOOLS).map((t) =>
    tool(
      'src/session/background-guide.ts',
      say(
        'Tasks and threads in direct mode, if this machine can run background jobs. Automatic runs of scheduled tasks do not have it.',
        '直连模式的任务和话题，本机能运行后台任务时。定时任务自动运行的没有。',
      ),
      t,
    ),
  ),
  ...tools(
    'src/session/schedule-guide.ts',
    say(
      'Rounds in which someone speaks, in the main chat and in tasks. Notices from tasks and rounds that start automatically do not have it.',
      '有人说话的一轮，主聊天和任务都有。任务的通知、自动开始的一轮没有。',
    ),
    SCHEDULE_TOOLS,
  ),
  tool(
    'src/session/schedule-computers.ts',
    say(
      'The same, where the requester can use their own computer: this parameter is added to schedule_task.',
      '同上，能用自己电脑的地方：schedule_task 多这一个参数。',
    ),
    { name: 'schedule_task', description: '', input: { computer: ON_COMPUTER } },
  ),
  ...tools(
    'src/executor/computer-tools.ts',
    say(
      "Tasks in direct mode that use a member's computer. With the screen component installed there are also screen_apps, screen_computer and screen_browser, provided by that component (Cua Driver).",
      '直连模式中使用成员电脑的任务。装有界面组件时，另有 screen_apps、screen_computer、screen_browser，由该组件（Cua Driver）提供。',
    ),
    COMPUTER_ACTIONS,
  ),
  ask,
  ...searchTools('/').map((t) =>
    tool(
      'src/executor/antigravity-tools.ts',
      say(
        'Only for the main chat with Antigravity: its own search works by running commands, which the main chat cannot do.',
        '只给 Antigravity 的主聊天：它自带的查找要靠执行命令，主聊天没有命令可用。',
      ),
      t,
    ),
  ),
];

// ---- Skills ----

export const SKILLS: Piece[] = [
  { title: 'team-harness-local', from: LOCAL_SKILL_FILE, when: say('Sandbox mode.', '沙箱模式。'), text: LOCAL_SKILL },
  {
    title: 'team-harness-tools',
    from: TOOL_SKILL_FILE,
    when: say('Sandbox mode, if a Harness repository is connected.', '沙箱模式，接入了 Harness 仓库。'),
    text: toolSkill('‹Harness repository›'),
  },
  {
    title: 'team-harness-environment',
    from: SKILL_FILE,
    when: say(
      'If the shared environment can be used and a Harness repository is connected. Ends with the default install script, see src/config/default-setup.ts.',
      '能使用共用环境，接入了 Harness 仓库。末尾附默认安装脚本，见 src/config/default-setup.ts。',
    ),
    text: environmentSkill({ url: '‹Harness repository›', defaultSetup: '‹default install script›\n' }),
  },
  {
    title: say('Submitting (Harness repository kept on this machine)', '提交（Harness 仓库存在本机）'),
    from: 'src/executor/harness-submit.ts',
    when: say(
      'Replaces step 3 in the two skills above; "After it is merged" becomes "After it is pushed".',
      '以上两个技能里的第 3 步换成这一段，“合并后”换成“推送后”。',
    ),
    text: submitStep(LOCAL_HARNESS, '‹description of the change›', '‹reason›'),
  },
  {
    title: 'write-repo-agents-md',
    from: REPO_RULES_SKILL_FILE,
    when: say(
      'Part of the template of the Harness repository; the team can change it.',
      '放在 Harness 仓库的模板里，团队可以修改。',
    ),
    text: REPO_RULES_SKILL,
  },
];
