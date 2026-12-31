// Contract for the configuration and credentials: who can get which credential, files only this account can read,
// mistakes explained on the spot; and escaping in the systemd service file.
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  daysLeft,
  OWN_KEYS,
  parseSettings,
  readSettings,
  Secrets,
  type Settings,
  serviceUnit,
  unknownSettings,
  writeSettings,
} from './index.ts';

const dir = mkdtempSync(join(tmpdir(), 'th-setup-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const RUN = {
  accounts: { model: { type: 'key', name: '示例', url: 'https://api.example.com', auth: 'bearer' } },
  model: { account: 'model', name: 'm' },
} as const;

describe('credentials', () => {
  it("the brain's own credentials never go to the gateway, even when an access configuration names them (INV-01)", () => {
    const s = new Secrets(dir);
    for (const name of [...Object.keys(OWN_KEYS), 'github']) s.set({ name }, `value-of-${name}`);
    for (const name of Object.keys(OWN_KEYS)) {
      assert.equal(s.get(name), `value-of-${name}`);
      assert.equal(s.forGateway(name), undefined);
    }
    assert.equal(s.forGateway('github'), 'value-of-github');
  });

  it('only this account can read or write the file; it is refused when permissions are loosened; the list shows no values', () => {
    const s = new Secrets(dir);
    const file = join(dir, 'secrets.json');
    s.set({ name: 'github', owner: '小王', expires: '2027-03-01' }, 'tok_1');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(
      s.list().find((k) => k.name === 'github'),
      { name: 'github', owner: '小王', expires: '2027-03-01' },
    );
    chmodSync(file, 0o644);
    assert.throws(() => s.get('github'), /权限过宽/);
    chmodSync(file, 0o600);
    const good = readFileSync(file, 'utf8');
    for (const broken of ['[]', '1', '{']) {
      writeFileSync(file, broken);
      assert.throws(() => s.get('github'), /应为 JSON 对象/, broken);
    }
    writeFileSync(file, good);
  });

  it('values with newlines or spaces, and malformed names or dates, are refused on the spot and the old ones stay', () => {
    const s = new Secrets(dir);
    assert.throws(() => s.set({ name: 'github' }, 'a\nx-evil: 1'), /是否复制完整/);
    assert.throws(() => s.set({ name: '__proto__' }, 'a'), /凭据名称/);
    assert.throws(() => s.set({ name: 'github', expires: '2027-13-01' }, 'a'), /到期日期/);
    assert.equal(s.get('github'), 'tok_1');
  });

  it('still valid on the expiry date itself', () => {
    const at = (now: string) => daysLeft({ name: 'x', expires: '2027-03-01' }, Date.parse(now));
    assert.equal(at('2027-02-27T12:00:00Z'), 2);
    assert.equal(at('2027-03-01T12:00:00Z'), 0);
    assert.equal(at('2027-03-02T12:00:00Z'), -1);
  });
});

describe('configuration', () => {
  it('reading back gives what was written, and the first write records the language; undefined when nothing was configured', () => {
    const d = mkdtempSync(join(dir, 'c-'));
    assert.equal(readSettings(d), undefined);
    const s = { ...RUN, channel: 'feishu', feishu: { appId: 'cli_a1b2c3d4e5f60718' } } as const;
    writeSettings(d, s);
    assert.deepEqual(readSettings(d), { ...s, language: 'zh' });
  });

  it('an unknown field only warns and is kept on the next save; an unreadable file is not overwritten', () => {
    const d = mkdtempSync(join(dir, 'c-'));
    const file = join(d, 'config.json');
    const other = { name: '本机助手', feishu: { appId: 'cli_00000000000000b2' }, direct: {} };
    const s = { ...RUN, channel: 'feishu', feishu: { appId: 'cli_a1b2c3d4e5f60718' }, bots: [other] } as const;
    const newer = { ...s, later: 1, feishu: { ...s.feishu, later: 2 }, bots: [{ ...other, later: 3 }] };
    writeFileSync(file, JSON.stringify(newer), { mode: 0o600 });
    const first = { name: '新的', feishu: { appId: 'cli_00000000000000c3' }, direct: {} };
    assert.deepEqual(unknownSettings(d), ['feishu.later', 'bots.0.later', 'later']);
    writeSettings(d, { ...(readSettings(d) as Settings), bots: [first, { ...other, name: '改名' }] });
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual([kept.later, kept.feishu.later, kept.bots[0].later, kept.bots[1].later], [1, 2, undefined, 3]);

    const broken = JSON.stringify({ ...s, channel: 'feishuu' });
    writeFileSync(file, broken, { mode: 0o600 });
    assert.throws(() => writeSettings(d, RUN as unknown as Settings), /config\.json 有误：channel/);
    assert.equal(readFileSync(file, 'utf8'), broken);
  });

  it('no username or password inside a URL; connecting Feishu needs an App ID', () => {
    const base = RUN;
    assert.throws(() => parseSettings({ ...base, harness: 'https://u:tok@h/x.git' }), /不能包含用户名和密码/);
    assert.throws(() => parseSettings({ ...base, harness: 'git@h:x.git' }), /http/);
    assert.throws(() => parseSettings({ ...base, channel: 'feishu' }), /appId/);
  });
});

describe('start at boot', () => {
  it('special characters in paths and the environment are escaped; stopping cleans up the whole group (INV-09)', () => {
    const unit = serviceUnit({ command: ['/opt/n o/$x', '100%'], env: { PATH: '/a:"b"', HOME: '/h', MODEL_KEY: 'k' } });
    assert.match(unit, /^ExecStart="\/opt\/n o\/\$\$x" "100%%"$/m);
    assert.match(unit, /^Environment="PATH=\/a:\\"b\\""$/m);
    assert.doesNotMatch(unit, /MODEL_KEY|HOME=/);
    assert.match(unit, /^KillMode=control-group$/m);
  });

  it('in the virtual machine the proxy comes from its file at every start and is not written down', () => {
    const o = { command: ['x'], env: { HTTPS_PROXY: 'http://old:1', no_proxy: 'a', NODE_EXTRA_CA_CERTS: '/ca' } };
    assert.match(serviceUnit(o), /old:1[\s\S]*no_proxy=a/);
    const unit = serviceUnit({ ...o, proxyFile: '/etc/team-harness/proxy.env' });
    assert.doesNotMatch(unit, /old:1|no_proxy/);
    assert.match(unit, /^Environment="NODE_EXTRA_CA_CERTS=\/ca"\nEnvironmentFile=-\/etc\/team-harness\/proxy\.env$/m);
  });

  it('keeps symlinks in PATH and adds the directory they point to now, so programs are found after the terminal closes or the machine restarts (D-68)', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'th-path-')));
    mkdirSync(join(dir, 'v1'));
    symlinkSync(join(dir, 'v1'), join(dir, 'link'));
    const unit = serviceUnit({ command: ['x'], env: { PATH: `${dir}/link:/gone` } });
    assert.ok(unit.includes(`Environment="PATH=${dir}/link:/gone:${dir}/v1"`), unit);
    rmSync(dir, { recursive: true });
  });
});
