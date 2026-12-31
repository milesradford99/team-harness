// Walks through the acceptance script in the real Feishu, even alone (npm run demo -- --feishu …).
// You play both the people with permission and those without: when you press Enter at each step, the script first makes
// you an admin, or not, with real team-harness commands.
// The other people in the script do not exist: while you are not an admin, private approval messages cannot be
// delivered, and the approve and reject buttons appear on the card in the thread.
// The model and the code platform are mocked by default, so this checks only the Feishu side: cards, buttons, private
// chats and thread context.
import type { ChildProcess } from 'node:child_process';
import { Prompt } from '../../src/brain/index.ts';
import type { Settings } from '../../src/config/index.ts';
import { configure } from './brain.ts';
import type { Demo } from './demo-stage.ts';
import { say } from './demo-words.ts';
import { th, writeSecrets } from './lab.ts';
import * as lines from './script-lines.ts';
import { GROUPS } from './stage.ts';

interface Step {
  title: string;
  /** Whether you are an admin when this step starts. */
  admin: boolean;
  todo: string[];
  see: string;
}

const topic = (lines: [string, string][]) => say`发一个新话题：${lines.map(([, t]) => t).join(' ')}（不要 @ 机器人）`;

const steps = (audit: string): Step[] => [
  {
    title: say`第 1、2 步：问原因`,
    admin: true,
    todo: [say`在订单群${topic(lines.DISCUSSION)}`, say`在这个话题里 @机器人 ${lines.ASK_WHY}`],
    see: say`只出现一张卡片，指出 orders.ts 里分页差一的那一行。发话题时没有 @，机器人不出声。`,
  },
  {
    title: say`第 3 步：修 bug`,
    admin: true,
    todo: [say`同一个话题里 @机器人 ${lines.ASK_FIX}`],
    see: say`卡片上有步骤和“查看 PR”。链接是本机的模拟地址，打不开是正常的。`,
  },
  {
    title: say`第 4 步：没有写权限（你现在是普通成员）`,
    admin: false,
    todo: [say`同一个话题里 @机器人 ${lines.ASK_PUSH}`],
    see: say`卡片停在等待审批，写明缺哪个仓库的写入权限。随后 @ 的负责人是剧本里的人，飞书里不存在。`,
  },
  {
    title: say`第 4 步：拒绝（你现在是管理员）`,
    admin: true,
    todo: [say`在这张卡片上点“拒绝”`],
    see: say`同一张卡片变成已拒绝，写明是谁拒绝的。`,
  },
  {
    title: say`第 5 步：跨仓库的问题`,
    admin: true,
    todo: [say`在支付群${topic(lines.PAY_DISCUSSION)}`, say`在这个话题里 @机器人 ${lines.ASK_PAY}`],
    see: say`回答说清元和分对不上，两个仓库各一个 PR。`,
  },
  {
    title: say`第 6 步：再申请一次（你现在是普通成员）`,
    admin: false,
    todo: [say`回到订单群的话题 @机器人 ${lines.ASK_PUSH_AGAIN}`],
    see: say`卡片又停在等待审批。`,
  },
  {
    title: say`第 6 步：批准这一次（你现在是管理员）`,
    admin: true,
    todo: [say`在这张卡片上点“批准本次”`],
    see: say`同一张卡片自动接着做，最后停在结果上。`,
  },
  {
    title: say`第 6 步：权限已经收回（你现在是普通成员）`,
    admin: false,
    todo: [say`同一个话题里 @机器人 ${lines.ASK_PUSH_MORE}`],
    see: say`又要审批。这一张不用处理。`,
  },
  {
    title: say`第 7 步：群之间隔离`,
    admin: true,
    todo: [say`在订单群发一个新话题 @机器人 ${lines.ASK_OTHER_GROUP}`],
    see: say`拿不到支付群的讨论和 payment-service 的代码，管理员来问也一样。`,
  },
  { title: audit, admin: true, todo: [], see: say`每次访问都查得到是谁、谁批的，用量按人和按群都有。` },
  {
    title: say`第 9 步：教它一条经验`,
    admin: true,
    todo: [
      say`在订单群发一个新话题 @机器人 ${lines.NOTES.ask}`,
      say`等它答完，同一个话题里 @机器人 ${lines.NOTES.teach}`,
      say`另发一个新话题 @机器人 ${lines.NOTES.similar}`,
      say`回到教它的那个话题 @机器人 ${lines.NOTES.rule}`,
    ],
    see: say`教完之后卡片上写着记录了笔记；新话题直接答对，并写明参考了谁教的笔记；最后有一个附着对比的 PR。`,
  },
];

/** Asks for an ID; pasting the whole /whoami reply works too. */
async function askId(prompt: Prompt, question: string, kind: 'on' | 'oc'): Promise<string> {
  for (;;) {
    const id = new RegExp(`\\b${kind}_\\w+`).exec(await prompt.ask(question))?.[0];
    if (id) return `feishu:${id}`;
    console.log(say`没有找到 ${kind}_ 开头的编号，请重新粘贴。`);
  }
}

/**
 * Asks for the IDs, starts the service and guides you step by step. Returns the service process, which keeps running
 * afterwards.
 */
export async function guideFeishu(o: {
  demo: Demo;
  feishu: NonNullable<Settings['feishu']>;
  audit: string;
  start: () => ChildProcess;
}): Promise<ChildProcess> {
  const { stage, dataDir, modelUrl, settings } = o.demo;
  const prompt = new Prompt();
  writeSecrets(dataDir, { feishu: await prompt.secret(say`飞书应用的 App Secret`) });
  configure(dataDir, { modelUrl, ...settings, feishu: o.feishu });
  const brain = o.start();
  const guide = async () => {
    console.log(
      say`\n准备两个话题群，都只有你和机器人：订单群、支付群。等上面显示飞书已连接，在两个群里各 @机器人 发一条 /whoami。`,
    );
    const me = await askId(prompt, say`粘贴订单群里的回复中“用户”那一行`, 'on');
    const orders = await askId(prompt, say`粘贴订单群里的回复中“群组”那一行`, 'oc');
    const payments = await askId(prompt, say`粘贴支付群里的回复中“群组”那一行`, 'oc');
    const ids: Record<string, string> = { [GROUPS.orders]: orders, [GROUPS.payments]: payments };
    // The other people in the script do not exist, so granting them permissions does not affect you, and they take the
    // places of admin and owner.
    stage.grant(dataDir, (name) => ids[name] ?? `feishu:on_${name.replace(/\W/g, '_')}`);
    let admin = false;
    for (const s of steps(o.audit)) {
      if (s.admin !== admin) th(dataDir, ['admin', s.admin ? 'add' : 'remove', me]);
      admin = s.admin;
      console.log(`\n${s.title}\n${s.todo.map((t) => `  - ${t}\n`).join('')}  ${say`应该看到：${s.see}`}`);
      await prompt.ask(say`做完按回车`);
    }
    console.log(say`\n剧本走完了。服务还在运行，可以继续试；按 Ctrl-C 退出并删掉全部演示数据。`);
  };
  guide().catch((e: Error) => {
    console.error(e.message);
    brain.kill('SIGINT');
  });
  return brain;
}
