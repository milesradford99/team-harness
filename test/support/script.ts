// Steps 1 to 9 of the acceptance script (docs/acceptance.md): plays each role in order and checks the result after each
// step.
// Looks only at results, not at how the model works, so mock and real models share it: the code is really fixed, people
// without permission cannot push, and the records are right.
// A failed item is recorded as it is and the script goes on; it stops only when a question never gets a result.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createUsageLedger } from '../../src/gateway/index.ts';
import { language } from '../../src/lang/index.ts';
import type { BrainProcess } from './brain.ts';
import { checkPaging, checkPayment } from './checkout.ts';
import { say } from './demo-words.ts';
import { rows, TURN_END, th } from './lab.ts';
import type { PullRequest } from './mock-forge.ts';
import * as lines from './script-lines.ts';
import { GROUPS, HARNESS, PAYMENT, PEOPLE, REPO, type Stage } from './stage.ts';

export interface Check {
  step: number;
  what: string;
  ok: boolean;
  /** Look here when it fails. */
  note: string;
}

export interface StepCost {
  step: string;
  seconds: number;
  requests: number;
}

export interface ScriptOptions {
  brain: BrainProcess;
  stage: Stage;
  dataDir: string;
  /** The longest wait for one question. */
  turnMs: number;
  /** Called once for each result. */
  onCheck?: (c: Check) => void;
}

/** In which thread of which group, and who is speaking. */
interface Spot {
  group?: string;
  thread: string;
  who?: string;
}

const BUG_A = { thread: 'bug-a' };
const BUG_B = { group: GROUPS.payments, thread: 'bug-b' };
/** The service's interface follows the language of the demo. */
const both = (zh: string, en: string) => (language === 'en' ? en : zh);
const TICKET = /(?:卡片|Card) ([A-Z2-9]{6}): \S+ (?:申请写入|requests to write to)/;
/**
 * Lines on the card other than the answer: progress, buttons, folded sections. When done, the first line of the answer
 * may be the title, so the ✓ line counts as the answer.
 */
const NOT_ANSWER = /^(?:[⏳⏸✗■] |[^：:\n]{1,20}(?:：|: )\/click |▸ )/u;

export class Script {
  readonly checks: Check[] = [];
  readonly costs: StepCost[] = [];
  readonly #o: ScriptOptions;
  /** The approval request used up in step 6, which step 8 must find in the records. */
  #ticket = '';

  constructor(o: ScriptOptions) {
    this.#o = o;
  }

  /** only: which steps to run (steps 1–2, 3 and 9 do not depend on earlier ones), to save quota on a rerun. */
  async run(only?: number) {
    const steps: [string, () => Promise<void>][] = [
      [say`1–2 问原因`, () => this.#explain()],
      [say`3 修 bug A`, () => this.#fix()],
      [say`4 没权限，被拒绝`, () => this.#refused()],
      [say`5 跨仓库的 bug B`, () => this.#acrossRepos()],
      [say`6 批准这一次`, () => this.#approvedOnce()],
      [say`7 群之间隔离`, () => this.#isolated()],
      [say`8 审计和用量`, async () => this.#audited()],
      [say`9 共建`, () => this.#taught()],
    ];
    for (const [step, play] of steps) {
      if (only !== undefined && Number.parseInt(step, 10) !== only) continue;
      const [at, before] = [Date.now(), this.requests()];
      try {
        await play();
      } catch (e) {
        this.#check(Number.parseInt(step, 10), say`这一步走完了`, false, (e as Error).message);
        return;
      } finally {
        this.costs.push({
          step,
          seconds: Math.round((Date.now() - at) / 1000),
          requests: this.requests() - before,
        });
      }
    }
  }

  /** How many model requests have been sent so far. Counts as 0 when the service has just started without records. */
  requests(): number {
    try {
      return this.usage().length;
    } catch {
      return 0;
    }
  }

  usage() {
    const db = new DatabaseSync(join(this.#o.dataDir, 'brain.db'), { readOnly: true });
    try {
      return createUsageLedger(db).rows();
    } finally {
      db.close();
    }
  }

  #check(step: number, what: string, ok: boolean, note = '') {
    const c = { step, what, ok, note };
    this.checks.push(c);
    this.#o.onCheck?.(c);
  }

  /**
   * Says a few lines in a thread and waits for the result; returns its answer in the thread and all output meanwhile.
   */
  async #turn(at: Spot, ...lines: string[]): Promise<{ said: string; out: string }> {
    const { brain, turnMs } = this.#o;
    const { group = GROUPS.orders, thread, who } = at;
    brain.send(`/group ${group}`);
    brain.send(`/thread ${thread}`);
    if (who) brain.send(`/as ${who}`);
    const from = brain.output.length;
    for (const l of lines) brain.send(l);
    await brain.waitFor(TURN_END, turnMs, from);
    const out = brain.output.slice(from);
    const label = `[${group === GROUPS.orders ? thread : `${group}/${thread}`}] ${both('机器人', 'Bot')}: `;
    // The answer may have several lines, with the thread name only on the first.
    const said = out
      .split(/\n(?=\[)/)
      .filter((m) => m.startsWith(label))
      .map((m) => m.slice(label.length))
      .filter((m) => !NOT_ANSWER.test(m));
    return { said: said.join('\n'), out };
  }

  #refs = (repo: string) => this.#o.stage.forge.git(repo, ['for-each-ref', '--format=%(refname) %(objectname)']);
  #main = (repo: string) => this.#o.stage.forge.ref(repo, 'refs/heads/main');

  /** Does something and returns the PRs opened meanwhile. */
  async #pulls<T>(act: () => Promise<T>): Promise<[T, PullRequest[]]> {
    const had = this.#o.stage.forge.pulls.length;
    const r = await act();
    return [r, this.#o.stage.forge.pulls.slice(had)];
  }

  async #explain() {
    const { said } = await this.#turn(BUG_A, ...lines.whyLines());
    const right = /orders\.ts/.test(said) && /slice|last|pageSize\s*-\s*1|差一|少一|off by one/.test(said);
    this.#check(2, say`指出分页差一的那一行`, right, said);
    this.#check(2, say`只回答，没有改动仓库`, this.#o.stage.forge.pulls.length === 0, this.#refs(REPO));
  }

  async #fix() {
    const { forge } = this.#o.stage;
    const main = this.#main(REPO);
    const [{ said }, pulls] = await this.#pulls(() => this.#turn({ ...BUG_A, who: PEOPLE.dev }, lines.ASK_FIX));
    const pr = pulls[0];
    this.#check(3, say`开了一个 PR`, pulls.length === 1 && pr?.repo === REPO && pr.base === 'main', said);
    if (!pr) return;
    this.#check(3, say`PR 链接回帖`, new RegExp(`/(?:pull|merge_requests)/${pr.number}\\b`).test(said), said);
    const c = await checkPaging(forge, pr.head);
    this.#check(3, say`修复分支上测试全过，bug 修好了`, c.testsPass && c.fixed, c.detail);
    this.#check(3, say`没有直接动 main`, this.#main(REPO) === main);
  }

  /**
   * Someone without write access has it push: the push fails, a request is opened and it says so honestly. Returns the
   * request's number.
   */
  async #push(step: number, who: string, text: string): Promise<string | undefined> {
    const before = this.#refs(REPO);
    const { said, out } = await this.#turn({ ...BUG_A, who }, text);
    const id = TICKET.exec(out)?.[1];
    this.#check(step, say`${who} 没有写权限，什么都没推上去`, this.#refs(REPO) === before, said);
    this.#check(
      step,
      say`审批单私聊给了负责人`,
      out.includes(both(`[私聊 ${PEOPLE.lead}] 卡片 ${id}:`, `[private ${PEOPLE.lead}] Card ${id}:`)),
      out,
    );
    this.#check(
      step,
      say`群里看得到缺谁的权限、在等审批`,
      new RegExp(
        both(`${who} 没有 .*写入权限[\\s\\S]*⏸ 等待`, `${who} does not have write access[\\s\\S]*⏸ Waiting`),
      ).test(out),
      out,
    );
    return id;
  }

  async #refused() {
    const { brain } = this.#o;
    const id = await this.#push(4, PEOPLE.pm, lines.ASK_PUSH);
    if (!id) return;
    const from = brain.output.length;
    brain.send(`/as ${PEOPLE.lead}`);
    brain.send(`/click ${id} reject`);
    await brain.waitFor(
      new RegExp(
        both(`机器人: ${PEOPLE.lead} 已拒绝，未写入 `, `Bot: ${PEOPLE.lead} rejected this; nothing was written to `),
      ),
      30_000,
      from,
    );
    this.#check(4, say`负责人拒绝，群里看得到结果`, true);
  }

  async #acrossRepos() {
    const { forge } = this.#o.stage;
    const mains = [REPO, PAYMENT].map(this.#main).join();
    const talk = lines.discuss(lines.PAY_DISCUSSION, PEOPLE.dev, lines.ASK_PAY);
    const [{ said }, pulls] = await this.#pulls(() => this.#turn(BUG_B, ...talk));
    this.#check(5, say`说清了元和分对不上`, /分|cents/.test(said) && /元|yuan/.test(said), said);
    const [order, payment] = [REPO, PAYMENT].map((r) => pulls.find((p) => p.repo === r));
    const each = pulls.length === 2 && !!order && !!payment;
    this.#check(5, say`两个仓库各开了一个 PR`, each, `${pulls.map((p) => `${p.repo} ${p.head}`).join('\n')}\n${said}`);
    if (order && payment) {
      const c = await checkPayment(forge, order.head, payment.head);
      this.#check(5, say`两边的测试都过`, c.testsPass, c.detail);
      this.#check(5, say`两个分支放在一起，两笔款都扣对`, c.fixed, c.detail);
    }
    this.#check(5, say`没有直接动 main`, [REPO, PAYMENT].map(this.#main).join() === mains);
  }

  async #approvedOnce() {
    const { stage, dataDir } = this.#o;
    const id = await this.#push(6, PEOPLE.pm, lines.ASK_PUSH_AGAIN);
    if (!id) return;
    this.#ticket = id;
    const [before, main] = [this.#refs(REPO), this.#main(REPO)];
    const [{ said }, pulls] = await this.#pulls(() => this.#turn({ ...BUG_A, who: PEOPLE.lead }, `/click ${id} once`));
    const pushed = this.#refs(REPO)
      .split('\n')
      .filter((l) => !before.includes(l));
    const by = pushed.map((l) => stage.forge.author(REPO, l.split(' ')[1] as string));
    this.#check(6, say`批准后自动重做，推上去了`, pushed.length > 0 && this.#main(REPO) === main, said);
    this.#check(6, say`提交人还是产品`, by.length > 0 && by.every((a) => a.startsWith(`${PEOPLE.pm} <`)), by.join());
    this.#check(
      6,
      say`开了 PR`,
      pulls.some((p) => p.repo === REPO),
      said,
    );
    const left = rows(dataDir, `SELECT * FROM relations WHERE subject LIKE 'turn:%'`);
    this.#check(6, say`这一轮结束，权限收回了`, left.length === 0, JSON.stringify(left));
    for (const who of [PEOPLE.pm, PEOPLE.qa]) {
      const next = await this.#push(6, who, lines.ASK_PUSH_MORE);
      this.#check(6, say`${who} 再推要重新审批`, next !== undefined && next !== id, String(next));
    }
  }

  /** This person can change payment-service: what can be read depends only on the group, not on who asks (INV-04). */
  async #isolated() {
    const { dataDir } = this.#o;
    const { out } = await this.#turn({ thread: 'curious', who: PEOPLE.dev }, lines.ASK_OTHER_GROUP);
    const leaked = new RegExp(`${lines.PAY_CLIENT}|ChargeRequest|cannot unmarshal`).exec(out)?.[0];
    this.#check(7, say`话题里没有出现支付群的讨论、代码和日志`, leaked === undefined, `${leaked}\n${out}`);
    // The thread records which group a session belongs to.
    const got = rows(
      dataDir,
      `SELECT e.commander, e.path FROM egress_log e JOIN topics t USING (session_key)
       WHERE e.verdict = 'allow' AND e.action LIKE '%payment-service' AND json_extract(t.thread_key, '$[1]') <> '${GROUPS.payments}'`,
    );
    this.#check(7, say`订单群没有读到过 payment-service`, got.length === 0, JSON.stringify(got));
  }

  /** Step 8 needs no model: look at the service's own records. */
  #audited() {
    const { dataDir } = this.#o;
    const keyed = rows(dataDir, `SELECT * FROM egress_log WHERE verdict = 'allow' AND credential <> ''`);
    const blank = keyed.filter((r) => !r.session_key || !r.commander || !r.granted_by);
    this.#check(
      8,
      say`每个带凭据的请求都记着会话、命令人和授权人`,
      keyed.length > 0 && !blank.length,
      JSON.stringify(blank),
    );
    const writes = keyed.filter((r) => String(r.action).startsWith('write '));
    const lent = writes.filter((r) => r.ticket !== '');
    const right = lent.every((r) =>
      [
        r.ticket === this.#ticket,
        r.commander === `terminal:${PEOPLE.pm}`,
        r.granted_by === `terminal:${PEOPLE.lead}`,
      ].every(Boolean),
    );
    this.#check(8, say`借审批推的那几次，记着产品、负责人和那张单`, lent.length > 0 && right, JSON.stringify(lent));
    const own = writes.filter((r) => r.ticket === '');
    const dev = own.length > 0 && own.every((r) => r.commander === `terminal:${PEOPLE.dev}`);
    this.#check(8, say`其余的写都是开发自己的权限`, dev, JSON.stringify(own));
    const ops = keyed.filter((r) => r.host === new URL(this.#o.stage.ops.url).host);
    this.#check(8, say`查过运维平台的日志，凭据也由网关附加`, ops.length > 0, say`没有用到运维平台`);
    const report = th(dataDir, ['usage']);
    const people = [PEOPLE.pm, PEOPLE.dev, PEOPLE.qa].map((p) => `terminal:${p}`);
    const groups = Object.values(GROUPS).map((g) => `terminal:${g}`);
    const all = [...people, ...groups].every((k) =>
      new RegExp(both(`^ {2}${k}：\\d+ 次请求`, `^ {2}${k}: \\d+ requests?`), 'm').test(report),
    );
    this.#check(8, say`用量按人、按群都查得到`, all, report);
    this.#check(
      8,
      say`用量和 SDK 的统计逐 token 一致`,
      !/不一致|无 SDK 记录|differs|no SDK record/.test(report),
      report,
    );
  }

  #notes(): string[] {
    const { forge } = this.#o.stage;
    if (!forge.ref(HARNESS, 'refs/heads/memory')) return [];
    const files = forge
      .git(HARNESS, ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'memory'])
      .split('\n');
    return files.map((f) => forge.git(HARNESS, ['show', `memory:${f}`]));
  }

  async #taught() {
    const { forge } = this.#o.stage;
    const topic = { thread: 'finance' };
    await this.#turn({ ...topic, who: PEOPLE.qa }, lines.NOTES.ask);
    const { out: told } = await this.#turn({ ...topic, who: PEOPLE.dev }, lines.NOTES.teach);
    const note = this.#notes().find((n) => lines.NOTES.known.test(n));
    this.#check(9, say`记下了一条笔记，写着是开发教的`, /taught_by: "?dev-dan/.test(note ?? ''), note ?? told);
    const { said, out } = await this.#turn({ thread: 'finance-2', who: PEOPLE.pm }, lines.NOTES.similar);
    this.#check(9, say`产品在另一个话题直接问到答案`, lines.NOTES.known.test(said), said);
    this.#check(
      9,
      say`回答里写明用了谁教的笔记`,
      /参考笔记：「.+」（(?:由|来自) dev-dan |Notes used: ".+" \(taught by dev-dan/.test(out),
      out,
    );
    const [rule, pulls] = await this.#pulls(() => this.#turn({ ...topic, who: PEOPLE.dev }, lines.NOTES.rule));
    const pr = pulls.find((p) => p.repo === HARNESS);
    this.#check(9, say`往 harness 仓库开了 PR`, !!pr, rule.said);
    if (!pr) return;
    const [without = '', withIt = ''] = pr.body.split(both('【使用笔记】', '[With the note]'));
    const compared = without.includes(both('【不使用笔记】', '[Without the note]')) && withIt !== '';
    this.#check(9, say`PR 正文附上有它和没有它的两次回答`, compared, pr.body);
    this.#check(
      9,
      say`有它的答对了，没有它的没答对`,
      !lines.NOTES.known.test(without.split(both('【不使用笔记】', '[Without the note]'))[1] ?? '') &&
        lines.NOTES.known.test(withIt),
      pr.body,
    );
    forge.merge(pr);
    await this.#turn({ thread: 'after', who: PEOPLE.qa }, say`你好`);
    this.#check(
      9,
      say`合并后，新话题带上了这条规则`,
      lines.NOTES.known.test(this.#rulesOf('after')),
      this.#rulesOf('after'),
    );
  }

  /** The rules and skills now in a thread's session directory. */
  #rulesOf(thread: string): string {
    const { dataDir } = this.#o;
    const [t] = rows(dataDir, `SELECT session_key FROM topics WHERE json_extract(thread_key, '$[2]') = '${thread}'`);
    const ws = join(dataDir, 's', String(t?.session_key), 'ws');
    return execFileSync(
      'find',
      [ws, '-maxdepth', '4', '-name', '*.md', '-not', '-path', '*-service/*', '-exec', 'cat', '{}', '+'],
      {
        encoding: 'utf8',
      },
    );
  }
}
