// Background jobs for demos and page tests (D-102): registration is real and the processes are fake. No command runs,
// and stopping only changes the state.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { BackgroundJobs, BackgroundState } from '../../src/contracts/index.ts';
import { pastTasks, pastTurns, WaitStore } from '../../src/session/index.ts';
import { say } from './demo-words.ts';

const HOUR = 3600_000;
const VITE = `
> web-shop@2.8.0 preview
> vite preview --host 0.0.0.0 --port 4173

  VITE v7.1.3  ready in 412 ms

  ➜  Local:   http://localhost:4173/
  ➜  Network: http://192.168.1.20:4173/
GET /checkout 200 14ms
GET /assets/index-B1x9.js 200 3ms`;
const IMPORT = Array.from(
  { length: 24 },
  (_, i) =>
    say`[${String(9 + Math.floor(i / 6)).padStart(2, '0')}:${i % 6}0] 已核对 ${(i + 1) * 5000} / 380000 笔，差异 ${Math.floor(i / 5)} 笔`,
).join('\n');

export class DemoJobs implements BackgroundJobs {
  readonly #states = new Map<string, BackgroundState>();
  readonly #dir: string;
  readonly #waits: WaitStore;
  /** When not empty, stopping fails. */
  broken = '';

  /** The database must have tasks first (demo-seed.ts). */
  constructor(db: DatabaseSync, dataDir: string) {
    this.#dir = join(dataDir, 'bg');
    this.#waits = new WaitStore(db);
    const [task] = pastTasks(db);
    const all = pastTurns(db, { limit: -1 });
    const own = all.find((t) => t.threadKey === task?.threadKey);
    const others = all.filter((t) => t.status === 'done' && !t.front && t.origin === '');
    const add = (
      [name, command, log]: [string, string, string],
      o: {
        turn?: (typeof all)[number] | undefined;
        hours: number;
        state?: BackgroundState;
        port?: number;
        url?: string;
        inside?: boolean;
      },
    ) => {
      const turn = o.turn as (typeof all)[number];
      const key = `demo${this.#states.size}`;
      const { port, url, inside } = o;
      const job = {
        key,
        name,
        command,
        dir: join(dataDir, 's', turn.sessionKey, 'ws'),
        ...(port ? { port } : {}),
        ...(url ? { url, inside: !!inside } : {}),
      };
      this.#states.set(key, o.state ?? { state: 'running' });
      mkdirSync(join(this.#dir, key), { recursive: true });
      writeFileSync(join(this.#dir, key, 'out.log'), log);
      const until = Date.now() + o.hours * HOUR;
      const at = { turnId: turn.id, threadKey: turn.threadKey, movedAt: Date.now(), follow: false, until, next: '' };
      return this.#waits.add({ ...at, kind: port ? 'serve' : 'run', job }).id;
    };
    add([say`订单预览页面`, 'cd projects/web-shop\nnpm run preview -- --host 0.0.0.0 --port 4173', VITE], {
      ...{ turn: own, hours: 21, port: 4173, url: 'http://192.168.1.20:4173', inside: true },
    });
    add([say`重新核对 7 月流水`, 'cd projects/order-service\nnode scripts/reconcile.mjs --month 2026-07', IMPORT], {
      ...{ turn: others[1], hours: 9 },
    });
    add([say`优惠券规则文档`, 'npx serve docs -l 8088', 'Serving docs at http://127.0.0.1:8088'], {
      ...{ turn: others[4], hours: 60, port: 8088, url: 'http://127.0.0.1:8088' },
    });
    add([say`接口联调环境`, 'npm ci && npm run dev', 'added 812 packages in 48s'], {
      turn: others[4],
      hours: 23,
      port: 9000,
    });
    const old = add([say`补齐优惠券流水`, 'node scripts/backfill.mjs', say`Error: 缺少 coupon_id 列`], {
      ...{ turn: others[7], hours: 3, state: { state: 'ended', how: 'exit', code: '1' } },
    });
    this.#waits.end(old, 'woken', say`后台命令「补齐优惠券流水」异常结束（退出码 1）`);
  }

  named(name: string): { id: number; key: string } {
    const found = this.#waits.jobs(0).find((j) => j.job.name === name);
    if (!found) throw new Error(say`没有后台任务 ${name}`);
    return { id: found.id, key: found.job.key };
  }

  look = async (key: string): Promise<BackgroundState> => this.#states.get(key) ?? { state: 'gone' };
  async stop(key: string) {
    if (this.broken) throw new Error(this.broken);
    this.#states.set(key, { state: 'ended', how: 'signal', code: 'TERM' });
  }
  async limit(key: string) {
    if (this.broken) throw new Error(this.broken);
    if ((await this.look(key)).state !== 'running') throw new Error(say`没有在运行`);
  }
  log = (key: string) => ({ file: join(this.#dir, key, 'out.log'), tail: '' });
  start = () => Promise.reject(new Error(say`演示里不启动后台任务`));
  address = async () => undefined;
  tidy = async () => {};
}
