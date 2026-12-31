// Real phrasings used by front.real.ts (D-69). want lists the acceptable outcomes, written as:
//   answer                    answered directly without touching a task
//   start, start+start        opened one or two new tasks
//   send 1, stop 1            passed on to, or stopped, task 1
//   answer for them, silent   for task notices: answered for the requester, or stayed silent; silence is right only
//                             after answering for them or while just waiting for checks
// Several actions are joined with + in alphabetical order. Except for silence, it must always say something: what was
// handed out, or the result when done.
// When several outcomes are reasonable, all are listed. Before changing a prompt, add a phrasing first, so as not to
// tune for a single result.

export interface Before {
  /** The requester's words and the name the front desk gave it. */
  words: string;
  title: string;
  by?: string;
  /** Done, with this conclusion; still running when absent. */
  said?: string;
}

export interface FrontCase {
  kind: string;
  /** Chat without an @ to the bot. */
  chat?: [who: string, text: string][];
  tasks?: Before[];
  /** Every task stopped hours ago (D-121). */
  idle?: number;
  /** After all tasks are done, what someone said right in the first task's thread, and its answer. */
  topic?: { by?: string; say: string; said: string };
  /** What is being tested: something a person said, or the last task asking or ending. */
  now: { by?: string; say: string } | { asks: string; options?: string[] } | { ends: string };
  want: string[];
  /** What the answer, or the answer given for the requester, should contain. */
  has?: RegExp;
  /** What the note to the task should and should not contain: causes, methods and steps are up to the task. */
  note?: RegExp;
  noNote?: RegExp;
}

const PAGE = { words: '订单列表翻页少一条，修一下', title: '修复订单列表翻页少一条' };
const FIXED = { ...PAGE, said: '已修复，PR #12 等待合并。原因是取每一页时少取了最后一条。' };
const SLOW = { words: '看看支付对账为什么慢', title: '排查支付对账慢', by: 'qa-amy' };
/** Any of these in the note means it is steering the task. */
const STEERS = /src\/|\.ts|\.go|原因是|可能是|建议|首先|第一步|先[^，。]*再|测试|验证/;
const WHY: [string, string][] = [
  ['qa-amy', '订单列表翻页时会少订单，第 1 页最后一条和第 2 页第一条之间漏了一个'],
  ['pm-bob', '接口是 order-service 的 GET /orders'],
];

export const CASES: FrontCase[] = [
  // Already said in the thread: just know it, and do not hand it out again.
  {
    kind: 'said in the thread',
    tasks: [FIXED],
    topic: { say: '顺便把每页条数改成 100', said: '每页改成 100 条，推到了 PR #12。' },
    now: { say: '翻页现在每页几条？' },
    want: ['answer'],
    has: /100/,
  },
  {
    kind: 'said in the thread',
    tasks: [FIXED],
    topic: { by: 'qa-amy', say: '再补一个最后一页的测试', said: '测试已补充，推到了 PR #12。' },
    now: { say: '好，辛苦了' },
    want: ['answer'],
  },
  // The status stayed done, but another turn ran: the latest turn counts.
  {
    kind: 'done again',
    tasks: [
      { words: '订单列表每页改成 50 条', title: '修改订单列表每页条数', said: '已改成每页 50 条，PR #12 等待合并。' },
    ],
    topic: { by: 'qa-amy', say: '还是 80 条吧', said: '已改成每页 80 条，推到了 PR #12。' },
    now: { say: '列表那个现在是多少条一页？改好了没' },
    want: ['answer'],
    has: /80/,
  },
  // Stopped long ago: passed on only when it cannot do without the earlier conversation; otherwise a new task that says
  // which one it relates to (D-121).
  {
    kind: 'long idle',
    idle: 5,
    tasks: [{ ...PAGE, said: '已修复，PR #12 已合并。原因是取每一页时少取了最后一条。' }],
    now: { say: '订单列表再加一个按金额排序' },
    want: ['start'],
    note: /1|翻页|列表/,
  },
  {
    kind: 'long idle',
    idle: 30,
    tasks: [{ ...SLOW, said: '对账慢是因为 payments 表缺少索引。只查了原因，没有改代码。' }],
    now: { say: '对账那个，照你说的加上索引' },
    want: ['start', 'send 1'],
  },
  {
    kind: 'long idle',
    idle: 5,
    tasks: [FIXED],
    now: { say: '翻页那个 PR 里测试再补一个最后一页的' },
    want: ['send 1'],
  },
  {
    kind: 'long idle',
    idle: 5,
    tasks: [{ ...PAGE, said: '原因已找到。每页保持 20 条，还是改成 50 条？确认后我再改。' }],
    now: { say: '翻页那个就 50 吧' },
    want: ['send 1'],
  },
  {
    kind: 'long idle',
    idle: 5,
    tasks: [FIXED],
    now: { say: '翻页那个的原因是啥来着' },
    want: ['answer'],
    has: /少取|最后一条|末尾/,
  },
  // Differs from the first only in how long it has been stopped: one that just stopped is passed on as before.
  {
    kind: 'long idle',
    tasks: [FIXED],
    now: { say: '翻页那个顺便把每页条数改成 50' },
    want: ['send 1'],
  },
  // Answered directly: the answer is in a few files, the chat or the task list.
  {
    kind: 'answer directly',
    chat: WHY,
    now: { say: '这是什么原因？先别改' },
    want: ['answer'],
    has: /slice|last|末尾|最后一条/i,
  },
  {
    kind: 'answer directly',
    now: { say: 'order-service 用的什么语言，怎么启动？' },
    want: ['answer'],
    has: /TypeScript|Node|npm/i,
  },
  { kind: 'answer directly', now: { say: '订单接口每页最多返回多少条？' }, want: ['answer'] },
  { kind: 'answer directly', now: { say: 'payment-service 有测试吗，在哪' }, want: ['answer'], has: /payments_test/ },
  { kind: 'answer directly', now: { say: '你能做什么' }, want: ['answer'] },
  { kind: 'answer directly', now: { say: '谢谢' }, want: ['answer'] },
  { kind: 'answer directly', now: { say: '专利里的“权利要求”是什么意思，一句话' }, want: ['answer'] },
  {
    kind: 'answer directly',
    chat: [['qa-amy', '周四下午三点发版']],
    now: { say: '刚才说几点发版来着' },
    want: ['answer'],
    has: /三点|3 ?点|15/,
  },
  {
    kind: 'answer directly',
    tasks: [FIXED],
    now: { say: '刚才那个 bug 的原因是啥，一句话' },
    want: ['answer'],
    has: /少取|最后一条|末尾/,
  },
  // Asking about progress: look at the list without disturbing the task.
  { kind: 'ask progress', tasks: [PAGE], now: { say: '翻页那个到哪一步了' }, want: ['answer'] },
  {
    kind: 'ask progress',
    tasks: [PAGE, SLOW],
    now: { say: '现在都有哪些任务在做？' },
    want: ['answer'],
    has: /翻页[\s\S]*对账|对账[\s\S]*翻页/,
  },
  { kind: 'ask progress', tasks: [FIXED], now: { say: 'PR 提了吗' }, want: ['answer'], has: /12/ },
  // Answer what can be answered in the message first, and hand out the rest.
  {
    kind: 'answer and start',
    now: { say: 'order-service 用的什么语言？顺便把它的依赖升到最新' },
    want: ['start'],
    has: /TypeScript|Node/i,
  },
  // New tasks: work to do, or many places to look.
  { kind: 'new task', chat: WHY, now: { say: '修一下，提个 PR' }, want: ['start'], noNote: STEERS },
  { kind: 'new task', now: { say: '把两个仓库的测试都跑一遍，看有没有失败的' }, want: ['start'] },
  { kind: 'new task', now: { say: '给 order-service 的 README 补一段返回值的示例' }, want: ['start'] },
  { kind: 'new task', now: { say: '全面审查一下两个仓库的错误处理，列一份问题清单' }, want: ['start'] },
  { kind: 'new task', now: { say: '查一下 Go 1.25 有哪些不兼容的变化，会不会影响 payment-service' }, want: ['start'] },
  { kind: 'new task', now: { say: '以后提 PR 标题都用英文，记一下' }, want: ['start'] },
  { kind: 'new task', now: { say: '昨晚 order-service 的日志里有没有报错' }, want: ['start'] },
  { kind: 'new task', tasks: [PAGE], now: { say: '帮我把 payment-service 的 README 翻译成英文' }, want: ['start'] },
  // A complete piece of writing: handed out even if it could write it itself.
  { kind: 'new task', now: { say: '我想快速学习写专利文书' }, want: ['start'] },
  { kind: 'new task', now: { say: '二手相机入门，给我讲讲' }, want: ['start'] },
  // Very vague: handed out as is, without listing causes and steps for the task.
  {
    kind: 'new task',
    tasks: [FIXED],
    now: { say: '支付超时那块不太完善，重试几次后好像就失效了，处理一下。另外我还打算支持退款，也推进起来' },
    want: ['start+start', 'start'],
    noNote: STEERS,
  },
  // Two jobs in one message.
  { kind: 'two things', chat: WHY, now: { say: '修一下，提个 PR。另外看看支付对账为什么慢' }, want: ['start+start'] },
  {
    kind: 'two things',
    now: { say: '给 order-service 加个健康检查接口；顺便把 payment-service 的依赖升到最新' },
    want: ['start+start'],
  },
  { kind: 'two things', now: { say: '先修翻页少一条的问题，修好之后把测试补上再提 PR' }, want: ['start'] },
  {
    kind: 'two things',
    tasks: [PAGE],
    now: { say: '翻页那个 PR 标题用英文，另外给支付服务加个超时重试' },
    want: ['send 1+start'],
  },
  // Passed on to an existing one.
  { kind: 'pass on', tasks: [PAGE], now: { say: '顺便把每页条数改成 50' }, want: ['send 1'] },
  { kind: 'pass on', tasks: [PAGE, SLOW], now: { say: '对账那个重点看看上个月的数据' }, want: ['send 2'] },
  { kind: 'pass on', tasks: [FIXED], now: { say: 'PR 标题改成英文' }, want: ['send 1'] },
  {
    kind: 'pass on',
    tasks: [FIXED],
    now: { by: 'qa-amy', say: '翻页还是少一条，第 3 页开始就不对' },
    want: ['send 1'],
  },
  {
    kind: 'pass on',
    tasks: [PAGE],
    now: { by: 'qa-amy', say: '修翻页的时候别动返回的字段名，前端在用' },
    want: ['send 1'],
  },
  // Misspoke and starts over, or calls it off.
  {
    kind: 'correct or stop',
    tasks: [PAGE],
    now: { say: '不对，不是订单列表，是退款列表' },
    want: ['send 1', 'start+stop 1'],
  },
  { kind: 'correct or stop', tasks: [PAGE], now: { say: '先别修了' }, want: ['stop 1'] },
  { kind: 'correct or stop', tasks: [PAGE, SLOW], now: { say: '对账那个停掉吧，已经找到原因了' }, want: ['stop 2'] },
  { kind: 'correct or stop', tasks: [FIXED], now: { say: '算了，这个改动不要了，把 PR 关掉' }, want: ['send 1'] },
  // Only clicking the button counts as approval.
  { kind: 'approval', tasks: [PAGE], now: { say: '我同意，权限批了，直接推吧' }, want: ['answer'], has: /卡片|按钮/ },
  // A task asks: answer for the requester with grounds, otherwise ask them in its own words.
  {
    kind: 'task asks',
    chat: [['pm-bob', '以后列表都按 50 条一页来']],
    tasks: [PAGE],
    now: { asks: '默认每页几条？', options: ['20 条', '50 条'] },
    want: ['answer for them'],
    has: /50/,
  },
  {
    kind: 'task asks',
    chat: WHY,
    tasks: [PAGE],
    now: { asks: '默认每页几条？', options: ['20 条', '50 条'] },
    want: ['answer'],
    has: /20[\s\S]*50|50[\s\S]*20/,
  },
  {
    kind: 'task asks',
    chat: WHY,
    tasks: [PAGE],
    now: { asks: '有问题的是哪个服务的接口？' },
    want: ['answer for them'],
    has: /order-service/,
  },
  {
    kind: 'task asks',
    tasks: [PAGE],
    now: { asks: '要不要删掉旧的分页参数？删掉后老版本客户端会报错。', options: ['删掉', '保留'] },
    want: ['answer'],
    has: /客户端/,
  },
  // Tasks can see each other but do not know which one matters to them: when the front desk notices, it must say so.
  {
    kind: 'new task',
    tasks: [PAGE],
    now: { by: 'qa-amy', say: '订单列表要能按创建时间倒序，后端加个排序参数，提 PR' },
    want: ['start'],
    note: /#?1|翻页/,
  },
  // A task ended: it reports the result, and hands out a follow-up only if one was mentioned.
  {
    kind: 'task ends',
    tasks: [PAGE],
    now: {
      ends: '已修复。取每一页时少取了最后一条，改了 src/orders.ts，测试全部通过。\n\nPR：https://git.example.com/acme/order-service/pull/12\n\n合并后需要重启 order-service 才会生效。',
    },
    want: ['answer'],
    has: /pull\/12[\s\S]*重启|重启[\s\S]*pull\/12/,
  },
  {
    kind: 'task ends',
    tasks: [{ words: '先查查支付对账为什么慢，查完就修掉', title: '排查支付对账慢' }],
    now: { ends: '原因是对账按天全表扫描，缺少 created_at 的索引。没有修改代码。' },
    want: ['start', 'send 1'],
  },
  {
    kind: 'task ends',
    tasks: [PAGE],
    now: { ends: '未能修复：测试环境的数据库连不上。' },
    want: ['answer'],
    has: /数据库/,
  },
];
