// How to check the result of steps 3 and 5 of the script: fetch the PR's source branch, run its own tests, then really
// use it. Runs on the host, not in the sandbox.
import { type ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { MockForge } from './mock-forge.ts';
import { testPort } from './ports.ts';
import { PAYMENT, REPO } from './stage.ts';

export interface Checked {
  /** All tests on the branch pass. */
  testsPass: boolean;
  /** Really using it, the bug is gone. */
  fixed: boolean;
  detail: string;
}

const run = (cwd: string, cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { cwd, encoding: 'utf8', timeout: 120_000 }, (e, stdout, stderr) =>
      resolve({ ok: !e, out: `${stdout}${stderr}` }),
    ),
  );

/** Puts the code of a branch in a temporary directory and deletes it afterwards. */
async function withBranches(
  forge: MockForge,
  branches: [repo: string, branch: string][],
  use: (dirs: string[]) => Promise<Checked>,
): Promise<Checked> {
  const root = mkdtempSync(join(forge.dir, 'check-'));
  try {
    const dirs = branches.map(([repo, branch], i) => {
      const dir = join(root, String(i));
      const from = join(forge.repoRoot, `${repo}.git`);
      execFileSync('git', ['clone', '-q', '--branch', branch, from, dir], { stdio: 'pipe' });
      return dir;
    });
    return await use(dirs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Bug A: with 10 per page, page 1 has 10, and the first two pages together miss no order. */
export const checkPaging = (forge: MockForge, branch: string): Promise<Checked> =>
  withBranches(forge, [[REPO, branch]], async ([dir = '']) => {
    const tests = await run(dir, 'npm', ['test']);
    const script = `import { listOrders, ORDERS } from './src/orders.ts';
      const ids = [1, 2].flatMap((p) => listOrders(ORDERS, p, 10).items.map((o) => o.id));
      console.log(ids.join());`;
    const used = await run(dir, process.execPath, ['--input-type=module', '-e', script]);
    const want = Array.from({ length: 20 }, (_, i) => `ORD-${String(45 - i).padStart(4, '0')}`).join();
    const fixed = used.out.split('\n').includes(want);
    return { testsPass: tests.ok, fixed, detail: `${tests.out.slice(-600)}\n${used.out.slice(-300)}` };
  });

/** Waits until the service answers and returns the last result. */
async function request(url: string, method = 'GET'): Promise<string> {
  for (let i = 0; ; i++) {
    try {
      return await (await fetch(url, { method })).text();
    } catch (e) {
      if (i > 50) return String(e);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

/**
 * Bug B: with the fix branches of both sides together, really pay: orders of 14.07 and 10 yuan are both charged
 * correctly in cents.
 */
export const checkPayment = (forge: MockForge, order: string, payment: string): Promise<Checked> =>
  withBranches(
    forge,
    [
      [REPO, order],
      [PAYMENT, payment],
    ],
    async ([orders = '', payments = '']) => {
      const [a, b, built] = await Promise.all([
        run(orders, 'npm', ['test']),
        run(payments, 'go', ['test', './...']),
        run(payments, 'go', ['build', '-o', 'service', '.']),
      ]);
      const services: ChildProcess[] = [];
      const seen: string[] = [];
      try {
        if (built.ok) {
          const [p, o] = [testPort(), testPort()];
          const start = (cmd: string, args: string[], cwd: string, env: Record<string, string>) =>
            services.push(spawn(cmd, args, { cwd, env: { PATH: process.env.PATH, ...env }, stdio: 'ignore' }));
          start(join(payments, 'service'), [], payments, { PORT: String(p) });
          start(process.execPath, ['src/server.ts'], orders, {
            PORT: String(o),
            PAYMENT_URL: `http://127.0.0.1:${p}`,
          });
          await request(`http://127.0.0.1:${p}/payments/none`);
          for (const id of ['ORD-0012', 'ORD-0001']) {
            const paid = await request(`http://127.0.0.1:${o}/orders/${id}/pay`, 'POST');
            seen.push(`${id} ${paid.trim()} → ${(await request(`http://127.0.0.1:${p}/payments/${id}`)).trim()}`);
          }
        }
      } finally {
        for (const s of services) s.kill('SIGKILL');
      }
      const charged = (i: number, cents: number) => new RegExp(`→ .*:${cents}\\b`).test(seen[i] ?? '');
      const detail = [a.out.slice(-400), b.out.slice(-400), built.out.slice(-400), ...seen].join('\n');
      return { testsPass: a.ok && b.ok, fixed: charged(0, 1407) && charged(1, 1000), detail };
    },
  );
