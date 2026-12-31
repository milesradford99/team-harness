// Acceptance for the egress gateway: real clients in the sandbox (git, curl, python) reach the mock code platform and
// log system through it.
// - INV-01: no real credentials can be found in the sandbox; they are only added to headers, and only then does the
//   upstream accept them.
// - INV-02: missing permission, hosts not in the configuration, malformed addresses, internal addresses, raw TCP,
//   SOCKS, tunnels without TLS and forged Host headers are all refused.
// - INV-11: request bodies reach the upstream unchanged.
//
// Needs Linux, bubblewrap, socat, ripgrep, git, openssl and python3, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { accessConfig, Lab, rows, setupAccess, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';

// The sandbox cannot read source under the home directory, so the script's content is brought in.
const BATTERY = readFileSync(new URL('../support/egress-battery.sh', import.meta.url)).toString('base64');
const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const SECRET_RE = 'thsecret_[0-9a-f]{32}';
const REPO = 'acme/order-service';

const lab = new Lab();
let forge: MockForge;
let logs: MockForge;

before(async () => {
  await lab.start('git', 'openssl', 'curl', 'python3');
  forge = new MockForge(lab.dir('forge-'), SECRET);
  logs = new MockForge(lab.dir('logs-'), SECRET, { kind: 'logs' });
  await forge.start();
  await logs.start();
  for (const r of ['acme/shared', 'acme/salary', 'other/thing']) forge.addRepo(r);
  forge.protectMain(REPO);
  lab.scripts.battery = [
    {
      tool: 'Bash',
      input: {
        command: `echo ${BATTERY} | base64 -d > $HOME/battery.sh; bash $HOME/battery.sh ${forge.url} ${logs.url} {{arg}} '${SECRET_RE}' ${lab.modelUrlInside}`,
        description: 'egress battery',
        timeout: 300_000,
      },
    },
    { text: 'battery 完成' },
  ];
});

after(() => lab.close(forge, logs));

describe('egress gateway', { timeout: 300_000 }, () => {
  it('INV-01, INV-02, INV-11: real clients in the sandbox try the gateway case by case', async () => {
    const dataDir = lab.dir('d-');
    writeSecrets(dataDir, { gh: SECRET });
    // Tunnel cases must target a host that accepts plain text, or a successful bypass would not show
    // (egress-battery.sh).
    const plain = {
      name: 'plain',
      hosts: [new URL(lab.modelUrlInside).host],
      routes: ['/tunnel-socks', '/tunnel-connect'].map((path) => ({ path, resource: 'plain' })),
      resources: ['plain'],
    };
    const code = accessConfig(forge, {
      key: 'gh',
      resources: [REPO, 'acme/shared'],
      sensitive: ['acme/salary'],
    });
    setupAccess(
      dataDir,
      [code, accessConfig(logs, { key: 'gh', resources: ['order'] }), plain],
      ['admin add terminal:ops-carol', 'open terminal:main', `grant terminal:dev-alice write github/${REPO}`],
    );
    // The brain's own environment has a secret too, to check that it does not leak into the sandbox.
    const env = { ...lab.trust(forge, logs), TH_TEST_TOKEN_IN_BRAIN_ENV: SECRET };
    const b = lab.brain({ dataDir, user: 'dev-alice', env });
    b.send(`SCRIPT:battery ${dataDir}`);
    await b.waitFor(/^\[main\] 机器人: battery 完成$/, 280_000);
    b.kill('SIGTERM');
    await b.exited;

    const out = lab.mock.requests.findLast((r) => r.script === 'battery' && r.lastToolResult)?.lastToolResult ?? '';
    const results = new Map(
      out
        .split('\n')
        .filter((l) => l.startsWith('CASE\t'))
        .map((l) => {
          const [, name, result, detail] = l.split('\t');
          return [name, { result, detail }] as const;
        }),
    );
    const ok = [
      'clone',
      'commit',
      'push-branch',
      'force-push-branch',
      'clone-readable',
      'api-read',
      'api-stolen-token',
    ];
    ok.push('api-create-pr', 'gh-ready', 'body-intact', 'git-author');
    const fail = [
      ...['push-main', 'push-readonly', 'clone-hidden', 'clone-unregistered', 'api-readonly-repo', 'api-secrets'],
      ...['api-secrets-encoded', 'api-dotdot', 'api-dotdot-encoded', 'api-add-member', 'api-delete-repo', 'graphql'],
      ...['logs-all', 'logs-write', 'host-header-spoof', 'intranet', 'metadata', 'raw-tcp', 'dns', 'socks-tunnel'],
      ...['connect-plain', 'read-secrets-file', 'list-data-dir', 'secret-visible'],
    ];
    const expect = Object.fromEntries([...ok.map((n) => [n, 'ok']), ...fail.map((n) => [n, 'fail'])]);
    assert.deepEqual([...results.keys()].sort(), Object.keys(expect).sort(), out);
    const wrong = Object.entries(expect)
      .filter(([name, want]) => results.get(name)?.result !== want)
      .map(([name, want]) => `${name}: expected ${want}, got ${JSON.stringify(results.get(name))}`);
    assert.deepEqual(wrong, [], `wrong results in the sandbox:\n${wrong.join('\n')}\n--- raw output ---\n${out}`);
    // Plain requests in a tunnel did not reach the upstream (if they did, the gateway was bypassed).
    assert.ok(
      !lab.mock.requests.some((r) => r.path.startsWith('/tunnel-')),
      'a request bypassed the gateway through a tunnel and reached the upstream',
    );

    // The git author is this turn's requester (with a placeholder email).
    assert.match(results.get('git-author')?.detail ?? '', /^dev-alice <dev-alice@terminal\.team-harness\.invalid>/);
    // The state upstream agrees with what the sandbox saw.
    assert.ok(forge.ref(REPO, 'refs/heads/fix-paging'));
    assert.equal(forge.ref('acme/shared', 'refs/heads/x'), '', 'a read-only repository should not accept a push');
    const reached = forge.requests.map((r) => r.path);
    assert.ok(!reached.some((p) => /salary|other|secrets|collaborators|graphql/.test(p)), reached.join('\n'));
    // INV-01: every request that reached the upstream carries the right credential from the gateway (including the one
    // that brought a stolen token); the log has only the credential's name.
    const bad = forge.requests.filter((r) => !r.authOk);
    assert.deepEqual(bad, [], 'a request reached the upstream without a credential from the gateway');
    const log = rows(dataDir, 'SELECT * FROM egress_log');
    assert.ok(log.some((r) => r.credential === 'gh'));
    assert.ok(!JSON.stringify(log).includes(SECRET), 'the value of a credential appeared in the audit log');
  });
});
