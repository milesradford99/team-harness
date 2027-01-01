// When an expiring credential is reported. Reaching an admin and not repeating after a restart are in the scenario test
// alarms.test.ts.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { expiryWarning } from './keys.ts';

const DAY = 24 * 3600_000;
const on = (days: number) => new Date(Date.now() + days * DAY).toLocaleDateString('sv-SE');

it('no reminder without an expiry date or when it is far off; within 14 days it says how many are left, after the date it says expired, with the owner', () => {
  assert.equal(expiryWarning({ name: 'gl' }), undefined);
  assert.equal(expiryWarning({ name: 'gl', expires: on(15) }), undefined);
  assert.equal(expiryWarning({ name: 'gl', expires: on(14) }), `凭据 gl 将于 ${on(14)} 到期，剩余 14 天`);
  assert.equal(expiryWarning({ name: 'gl', expires: on(0) }), `凭据 gl 将于 ${on(0)} 到期，剩余 0 天`);
  assert.equal(
    expiryWarning({ name: 'gl', expires: on(-1), owner: '林晓' }),
    `凭据 gl 已于 ${on(-1)} 到期，负责人：林晓`,
  );
});
