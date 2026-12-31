// D-108: several bots share the tasks of one chat: each can see, pass on and stop them, but the bot that handed a task
// out still does the work (INV-19).
// Feishu is a mock, and the two bots share one fake agent whose tool calls come from the script; the session layer and
// permission tables are real.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { Question, TurnRequest } from '../../src/contracts/index.ts';
import { feishuDriver, removeDirs, setup, stopped, until } from '../support/channel-drivers.ts';
import { APP_ID, BOT_NAME } from '../support/mock-feishu.ts';

after(removeDirs);

const HELPER = { id: 'cli_00000000000000b2', secret: 'helper-secret', name: '助手' };
const TEAM = 'oc_team';
const OTHER = 'oc_team2';
type Answer = string | Question[] | undefined;
type Play = (r: TurnRequest) => Promise<Answer> | Answer;
/** Who speaks, to which bot and where; no place means the main chat. */
interface Where {
  user?: string;
  bot?: string;
  chat?: string;
  topic?: string;
  quote?: string;
  private?: boolean;
}

const isFront = (r: TurnRequest) => !!r.readTools;
const use = async (r: TurnRequest, name: string, input: Record<string, unknown> = {}) => {
  const tool = r.tools?.find((t) => t.name === name);
  assert.ok(tool, `has the tool ${name}`);
  return tool.call(input as never);
};
const asked = (r: TurnRequest) => /<message from="[^"]+">\n([\s\S]*)\n<\/message>$/.exec(r.prompt)?.[1] ?? '';
const catalogIn = (r: TurnRequest) => /<tasks>[\s\S]*<\/tasks>/.exec(r.prompt)?.[0] ?? '';
const newsIn = (r: TurnRequest) => /<task_changes>[\s\S]*<\/task_changes>/.exec(r.prompt)?.[0] ?? '';

/**
 * front is what the front desk does in addition; if it returns nothing, "开 X" opens task X, "转 N" passes on to N and "停
 * N" stops N. task is how a task answers.
 */
async function scene(
  play: { front?: Play; task?: Play; direct?: boolean },
  f: (t: Awaited<ReturnType<typeof kit>>) => Promise<void>,
) {
  const t = await kit(play);
  try {
    await f(t);
    assert.ifError(t.broke());
  } catch (e) {
    throw t.broke() ?? e;
  } finally {
    t.sessions.stop();
    t.d.close();
  }
}

async function kit({ front, task, direct }: { front?: Play; task?: Play; direct?: boolean }) {
  const d = await feishuDriver({ helper: HELPER });
  const { mock } = d;
  mock.members.set(OTHER, [['ou_pm', 'pm-bob']]);
  const t = await setup(() => d, { helper: HELPER.id, ...(direct ? { direct: HELPER.id } : {}) });
  t.grants.open(`feishu:${OTHER}`);
  if (!direct) for (const g of [TEAM, OTHER]) t.access.host(`feishu:${g}`, HELPER.id, 'cli:test');
  /** Which bot runs this turn; empty for the first. */
  const botOf = (r: TurnRequest) => {
    const row = t.db.prepare('SELECT thread_key FROM topics WHERE session_key = ?').get(r.sessionKey);
    return (JSON.parse(String(row?.thread_key)) as string[])[3];
  };
  /** A failed assertion in the script must fail the test, not just count as a task error. */
  let broke: unknown;
  /** What the front desk got from its tools, errors included. */
  const told: string[] = [];
  const orders: Play = async (r) => {
    const [, what, arg] = /^(开|转|停) (\S+)/.exec(asked(r)) ?? [];
    const call = {
      开: () => use(r, 'start_task', { title: arg }),
      转: () => use(r, 'send_to_task', { task: Number(arg) }),
      停: () => use(r, 'stop_task', { task: Number(arg) }),
    }[what ?? ''];
    if (call) told.push(await call().catch((e: Error) => e.message));
    return asked(r) ? '好。' : '前台转述了结果';
  };
  t.executor.play = async (r) => {
    try {
      if (!isFront(r)) return (await task?.(r)) ?? '做好了';
      return (await front?.(r)) ?? (await orders(r));
    } catch (e) {
      broke ??= e;
      throw e;
    }
  };
  const fronts = (bot?: string) => t.executor.turns.filter((r) => isFront(r) && botOf(r) === bot);
  const works = (bot?: string) => t.executor.turns.filter((r) => !isFront(r) && botOf(r) === bot);
  const say = (text: string, o: Where = {}) =>
    mock.say({
      ...{ chat: o.chat ?? TEAM, user: o.user ?? 'ou_pm', text, bots: [o.bot ?? APP_ID], mention: !o.private },
      ...(o.topic ? { threadId: o.topic } : { topicless: true }),
      ...(o.quote ? { quote: o.quote } : {}),
      ...(o.private ? { private: true } : {}),
    });
  /** Says something, waits until everything it caused is done, and returns the turn that heard it. */
  const ask = async (text: string, o: Where = {}) => {
    const before = t.executor.turns.length;
    const mine = () => t.executor.turns.slice(before).find((r) => r.prompt.includes(text) && botOf(r) === o.bot);
    say(text, o);
    await until(`started handling: ${text}`, () => !!mine());
    await settle();
    return mine() as TurnRequest;
  };
  /** The notice is queued only after a task ends, so look several times until nothing new appears. */
  const settle = async () => {
    for (let n = -1; n !== t.executor.turns.length; ) {
      n = t.executor.turns.length;
      await t.sessions.idle();
      await new Promise((r) => setTimeout(r, 60));
    }
  };
  /** Messages a bot has sent in the main chat. */
  const spoken = (bot: string) => mock.main(TEAM).filter((m) => m.sender.id === bot);
  return { ...t, d, mock, told, fronts, works, say, ask, settle, spoken, broke: () => broke };
}

describe('D-108: several bots share the tasks of a chat', { timeout: 90_000, concurrency: true }, () => {
  it('INV-19: another bot can see, look up and quote it; when passed on, the original bot still does it, the one that passed it on reports the result, and the original front desk knows too', () =>
    scene(
      {
        front: async (r) => {
          if (asked(r) !== '翻页怎么样了') return undefined;
          assert.match(
            await use(r, 'read_task', { task: 1 }),
            /bot="[^"]+"[^>]*>\nWhat people asked it to do:\n\[pm-bob\] 开 修翻页/,
          );
          assert.match(await use(r, 'find_tasks', { keyword: '修好了' }), /title="修翻页"[\s\S]*1 in total/);
          return '已经修好';
        },
        task: (r) => (r.prompt.includes('转 1') ? '改成 50 条了' : '修好了'),
      },
      async ({ ask, works, fronts, spoken, mock }) => {
        await ask('开 修翻页');
        const seen = await ask('翻页怎么样了', { bot: HELPER.id });
        assert.match(catalogIn(seen), new RegExp(`id="1" title="修翻页" owner="pm-bob" bot="${BOT_NAME}"`));
        assert.doesNotMatch(catalogIn(fronts()[0] as TurnRequest), / bot=/);

        const result = spoken(APP_ID).findLast((m) => mock.cardOf(m).includes('前台转述了结果'));
        const moved = await ask('转 1 每页 50 条', { bot: HELPER.id, quote: result?.message_id as string });
        assert.match(moved.prompt, /\(Quotes task #1 "修翻页"\)/);
        assert.equal(works(HELPER.id).length, 0, 'the helper did not do it itself');
        assert.equal(works().length, 2);
        assert.equal(works()[1]?.sessionKey, works()[0]?.sessionKey, 'carries on the original conversation');
        assert.equal(works()[1]?.commander.name, 'pm-bob');
        assert.match(
          mock.textsOf(mock.thread(mock.opened[0] as string)).join('\n'),
          /原话\*\*（由机器人「助手」转来）/,
        );

        const update = fronts(HELPER.id).at(-1)?.prompt ?? '';
        assert.match(update, new RegExp(`Task #1 "修翻页", run by the bot "${BOT_NAME}"[\\s\\S]*改成 50 条了`));
        assert.match(mock.cardOf(spoken(HELPER.id).at(-1) as never), /前台转述了结果/);
        const next = newsIn(await ask('还有别的吗'));
        assert.match(next, /from="passed on by the bot 助手"/);
        assert.match(next, /the bot "助手" has already reported the result in the chat/);
        assert.equal(newsIn(await ask('没有了吧')), '', 'what was seen is not given again');
      },
    ));

  it('another bot passes on an addition while the task runs: it goes in at once, and the one that passed it on reports the end', () => {
    const [started, added] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    return scene(
      {
        task: async () => {
          started.resolve();
          await added.promise;
          return '一起改好了';
        },
      },
      async ({ say, told, executor, works, fronts, settle }) => {
        say('开 修翻页');
        await started.promise;
        say('转 1 每页 50 条', { bot: HELPER.id });
        await until('handed in', () => told.length === 2 && executor.added.length === 1);
        assert.match(told[1] ?? '', /reads it after its current step/);
        added.resolve();
        await settle();
        assert.equal(works().length, 1);
        assert.match(fronts(HELPER.id).at(-1)?.prompt ?? '', /<task_update>[\s\S]*一起改好了/);
        assert.ok(!fronts().some((r) => r.prompt.includes('<task_update>')), 'reported only once');
      },
    );
  });

  it('another bot can stop it, and the thread says who did', () => {
    const started = Promise.withResolvers<void>();
    return scene(
      {
        task: async (r) => {
          started.resolve();
          await stopped(r);
          return undefined;
        },
      },
      async ({ say, ask, told, mock }) => {
        say('开 修翻页');
        await started.promise;
        await ask('停 1', { bot: HELPER.id, user: 'ou_qa' });
        assert.equal(told.at(-1), '已停止 #1。');
        const topic = mock.thread(mock.opened[0] as string).map((m) => mock.cardOf(m));
        assert.match(topic.join('\n'), /qa-amy/);
      },
    );
  });

  it('INV-06: other groups and private chats with the bots can neither see it nor pass anything on to it', () =>
    scene({}, async ({ ask, told }) => {
      await ask('开 修翻页');
      for (const where of [
        { chat: OTHER, bot: HELPER.id },
        { chat: OTHER },
        { private: true, bot: HELPER.id },
        { private: true },
      ]) {
        const r = await ask('转 1', where);
        assert.match(catalogIn(r), /No tasks/);
        assert.match(told.at(-1) ?? '', /no task #1/);
      }
    }));

  it("INV-14: tasks can see another bot's tasks and exchange messages, marked with the task they came from", () =>
    scene(
      {
        task: async (r) => {
          if (!r.prompt.includes('开 做导出')) return '翻页修好了';
          assert.match(r.prompt, new RegExp(`<other_tasks>\\n<task id="1" title="修翻页"[^>]* bot="${BOT_NAME}"`));
          assert.match(await use(r, 'read_tasks', { task: 1 }), /翻页修好了/);
          assert.match(
            await use(r, 'message_task', { task: 1, message: '参数改名了' }),
            /runs another round for this message/,
          );
          return '导出做好了';
        },
      },
      async ({ ask, works }) => {
        await ask('开 修翻页');
        await ask('开 做导出', { bot: HELPER.id });
        assert.equal(works(HELPER.id).length, 1);
        assert.match(works()[1]?.prompt ?? '', /<task_message task="2" title="做导出"[^>]*>\n参数改名了/);
      },
    ));

  it("an @ to another bot in a task's thread: both front desks learn what was said and to whom, and the task's status does not change", () =>
    scene(
      { task: (r) => (r.prompt.includes('你怎么看') ? '建议加上测试' : '修好了') },
      async ({ ask, mock, works }) => {
        await ask('开 修翻页');
        await ask('你怎么看', { bot: HELPER.id, topic: mock.opened[0] as string });
        assert.equal(works(HELPER.id).length, 1);
        const mine = newsIn(await ask('有什么新情况'));
        assert.match(mine, /from="said to the bot 助手 in the thread"[\s\S]*\[pm-bob\] 你怎么看[\s\S]*建议加上测试/);
        const its = newsIn(await ask('你说了什么', { bot: HELPER.id }));
        assert.match(its, /from="said to you in the thread"[\s\S]*你怎么看/);
      },
    ));

  it('INV-19: a sandboxed agent cannot direct a direct-mode one by itself, nor answer it for a person; a person must be allowed to use it before passing on', () =>
    scene(
      {
        direct: true,
        front: async (r) => {
          if (!r.prompt.includes('<task_question>')) return undefined;
          const refused = await use(r, 'answer_task', { answer: '50 条', basis: '猜的' }).catch(
            (e: Error) => e.message,
          );
          assert.match(refused, /Ask the requester[\s\S]*run by the bot "助手" directly on the server/);
          return '每页几条？';
        },
        task: async (r) => {
          if (r.prompt.includes('转 1')) return [{ question: '每页几条？', options: [] }] as unknown as Question[];
          if (!r.prompt.includes('开 做导出')) return '翻页修好了';
          const refused = await use(r, 'message_task', { task: 1, message: '删掉旧接口' }).catch(
            (e: Error) => e.message,
          );
          assert.match(
            refused,
            /Not sent to #1: it is run by the bot "助手" directly on the server, and an agent in the sandbox cannot message it/,
          );
          return '导出做好了';
        },
      },
      async ({ ask, works, told, fronts }) => {
        await ask('开 修翻页', { bot: HELPER.id, user: 'ou_carol' });
        await ask('开 做导出');
        assert.equal(works(HELPER.id).length, 1, 'the message did not wake the direct-mode task');
        await ask('转 1');
        assert.match(
          told.at(-1) ?? '',
          /Not passed on to #1: it is run by the bot "助手", which pm-bob cannot use now/,
        );
        assert.equal(works(HELPER.id).length, 1);
        await ask('转 1', { user: 'ou_carol' });
        assert.match(told.at(-1) ?? '', /Passed on to #1/);
        assert.equal(works(HELPER.id).length, 2);
        assert.match(fronts().at(-1)?.prompt ?? '', /<task_question>/, 'whoever passed it on asks the question');
      },
    ));

  it("INV-19, D-109: when a sandboxed task's bot becomes direct in the middle of it, this turn still cannot direct a direct-mode one", () => {
    let change = () => {};
    return scene(
      {
        direct: true,
        task: async (r) => {
          if (!r.prompt.includes('开 做导出')) return '翻页修好了';
          change();
          const refused = await use(r, 'message_task', { task: 1, message: '删掉旧接口' }).catch(
            (e: Error) => e.message,
          );
          assert.match(refused, /Not sent to #1: it is run by the bot "助手" directly on the server/);
          return '导出做好了';
        },
      },
      async ({ ask, works, sessions, another }) => {
        await ask('开 修翻页', { bot: HELPER.id, user: 'ou_carol' });
        const { others } = another().crew;
        change = () => void sessions.change({ crew: { first: others[HELPER.id] as (typeof others)[string], others } });
        await ask('开 做导出');
        assert.equal(works(HELPER.id).length, 1, 'the message did not wake the direct-mode task');
      },
    );
  });

  it('INV-19: after a bot is deleted, its tasks can still be looked up but not passed on, and no other bot takes them over', () =>
    scene({}, async ({ ask, restart, sessions, works, fronts, told }) => {
      await ask('开 修翻页', { bot: HELPER.id });
      sessions.stop();
      const again = restart('1', true);
      const pm = { channel: 'feishu', id: 'on_pm', name: 'pm-bob' };
      const said = { id: 'om_after', text: '转 1', sender: pm, mentionsBrain: true };
      again.handlers.message({ ...said, thread: { space: TEAM, thread: '' } });
      await until('passed on', () => told.length === 2);
      await again.idle();
      assert.match(catalogIn(fronts().at(-1) as TurnRequest), /title="修翻页"[^>]* bot="助手"/);
      assert.match(told[1] ?? '', /Not passed on to #1: the bot that runs it has been deleted or paused/);
      assert.deepEqual([works(HELPER.id).length, works().length], [1, 0]);
      again.stop();
    }));
});
