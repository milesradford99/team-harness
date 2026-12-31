// Connecting a system whose owner can only provide an admin account (D-57): not possible until every condition is met,
// and then it needs one more confirmation; one command disables it in an emergency.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, it } from 'node:test';
import { BrainProcess, CLI, NODE_ARGS } from '../support/brain.ts';
import { Lab } from '../support/lab.ts';

const lab = new Lab();
const dir = lab.dir('connect-');
after(() => lab.close());

const run = (words: string[], answers: string[] = []) =>
  BrainProcess.command(
    process.execPath,
    [...NODE_ARGS, CLI, ...words, '--data-dir', dir],
    {},
    answers.map((a) => `${a}\n`).join(''),
  );
const file = (routes: object[]) => {
  const path = join(dir, 'ops.json');
  const c = { name: 'ops', hosts: ['ops.corp'], routes, keys: { write: 'ops' }, resources: ['order'] };
  writeFileSync(path, JSON.stringify(c));
  return path;
};
const good = { path: '/{app}/restart', method: ['POST'], resource: '{app}' };

it('a superuser account: refused without an owner and an expiry date, refused when an attack case gets through, --yes does not skip it, and neither does a mistyped name', async () => {
  await run(['key', 'set', 'ops'], ['root-key']);
  const loose = await run(['connect', file([good])], ['y', 'y', 'ops']);
  assert.equal(loose.status, 1);
  assert.match(loose.stderr, /必须设置负责人和到期日期/);

  await run(['key', 'set', 'ops', '--owner', '小王', '--expires', '2099-01-01'], ['root-key']);
  const members = { path: '/{app}/members', method: ['POST'], resource: '{app}' };
  const wide = await run(['connect', file([good, members])], ['y', 'y', 'ops']);
  assert.match(wide.stdout, /攻击用例未拦截：.*members/);
  assert.match(wide.stderr, /所有攻击用例必须被拦截/);

  const skipped = await run(['connect', file([good]), '--superuser', '--yes']);
  assert.notEqual(skipped.status, 0);
  assert.match((await run(['connect', file([good])], ['y', 'y', 'no'])).stdout, /已取消，未接入。\s*$/);
  assert.match((await run(['connect'])).stdout, /尚未接入任何系统/);
});

it('connects once every condition is met, and the list shows it as a superuser account; one command each to disable and restore it', async () => {
  const r = await run(['connect', file([good])], ['y', 'y', 'ops']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /允许清单是唯一的限制[\s\S]*已接入 ops/);
  assert.match((await run(['connect'])).stdout, /ops：ops\.corp（超级账号）\n/);
  await run(['connect', '--off', 'ops']);
  assert.match((await run(['connect'])).stdout, /（已停用）/);
  await run(['connect', '--on', 'ops']);
  assert.doesNotMatch((await run(['connect'])).stdout, /已停用/);
});
