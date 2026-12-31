import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { Alarm } from './line.ts';
import { siteNotices } from './site-notices.ts';

it('a site that needs a sign-in is reported once and not again within 6 hours; each site is reported separately (D-93)', () => {
  const said: Alarm[] = [];
  let now = 1000;
  const tell = siteNotices(
    (a) => said.push(a),
    () => now,
  );
  tell('opencli', '小红书');
  tell('opencli', '小红书');
  tell('opencli', '知乎');
  assert.deepEqual(
    said.map((a) => a.title),
    ['小红书 需要登录或验证', '知乎 需要登录或验证'],
  );
  assert.match(said[0]?.line ?? '', /管理后台的“外部工具”.*opencli.*网站登录/);
  now += 6 * 3600_000 + 1;
  tell('opencli', '小红书');
  assert.equal(said.length, 3);
  tell('opencli', '小红书', true);
  assert.match(said[3]?.line ?? '', /已暂停对小红书的全部操作/, 'a pause by the platform is reported every time');
});
