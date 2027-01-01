// Acceptance (D-86): direct mode has everything sandbox mode has, plus what this machine has. The service and Claude
// Code are real; the model is a mock.
// - even with nothing signed in or installed on the machine, it is like the sandbox: business repositories are in
//   place, commands the team installed work, pushing works, and so do server-side tools;
//   the service swaps in the credentials, the agent holds only placeholders, and sensitive repositories still go only
//   to the chosen groups.
// - what the machine has is still there: the home directory, environment variables, local services and commands only
//   this machine has, which the team's programs can use too.
// - it leaves the machine's graphical desktop alone, except for what direct.env names (D-99).
// - connected without a credential, it uses the machine's own git sign-in; requests to systems that are not connected
//   pass unchanged.
// - the same for Claude Code and Pi; with a network line on, only model requests use it.
// - no processes left after stopping or killing, and threads do not affect each other.
//
// Needs Linux, bubblewrap, uidmap, pivot_root or busybox, git, openssl and curl, and cannot run as root.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Settings } from '../../src/config/index.ts';
import { agentPath } from '../support/agents.ts';
import { BrainProcess, CLI, configure, NODE_ARGS, processesWith, until } from '../support/brain.ts';
import { accessConfig, bash, Lab, rows, setupAccess, th, turn, writeSecrets } from '../support/lab.ts';
import { MockForge } from '../support/mock-forge.ts';
import { ISP, ISP_EXIT, MockLine } from '../support/mock-line.ts';
import { seedTinyLinux } from '../support/tiny-linux.ts';

const SECRET = `thsecret_${randomBytes(16).toString('hex')}`;
const HARNESS = 'acme/harness';
const lab = new Lab();
const local = createServer((_, r) => r.end('local-service'));
let forge: MockForge;
let trust: Record<string, string> = {};

/**
 * The team's script: installs a command that itself uses mine, found only on this machine; and one that clears the
 * environment and starts two nested sandboxes.
 */
const SETUP = `put() { cat > /usr/local/bin/$1; chmod +x /usr/local/bin/$1; }
printf '#!/bin/sh\\necho "netcheck $(cat /etc/team.conf) $(mine)"\\n' | put netcheck
printf '#!/bin/sh\\necho "echo added" > /usr/local/bin/added; chmod +x /usr/local/bin/added; echo changed > /etc/team.conf\\n' | put install-more
printf '#!/bin/sh\\nenv -i PATH="$PATH" bwrap --ro-bind / / --dev /dev --proc /proc -- bwrap --ro-bind / / -- mine\\n' | put boxed
printf '#!/bin/sh\\ncat > /usr/local/bin/$1; chmod +x /usr/local/bin/$1\\n' | put put-in
echo one > /etc/team.conf
`;

interface Machine {
  dataDir: string;
  home: string;
  start(): BrainProcess;
}

interface Setup {
  /** Whether its own git is signed in. */
  login: boolean;
  /** Whether a credential was given when connecting the code platform. */
  keys: boolean;
  /** Uses sandbox mode instead. */
  sandbox?: boolean;
  settings?: Partial<Settings>;
  env?: Record<string, string>;
}

function machine({ login, keys, sandbox = false, settings, env: more }: Setup): Machine {
  const home = lab.dir('home-');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'mine'), '#!/bin/sh\necho from-mine\n', { mode: 0o755 });
  if (login) {
    writeFileSync(join(home, '.git-credentials'), `https://x-access-token:${SECRET}@${forge.host}\n`);
    const helper = `[credential]\n helper = store\n[http]\n sslCAInfo = ${forge.caFile}\n`;
    writeFileSync(join(home, '.gitconfig'), `[user]\n name = Machine Owner\n email = me@machine.invalid\n${helper}`);
  }
  const dataDir = lab.dir('dt-');
  configure(dataDir, {
    ...(sandbox ? { modelUrl: lab.modelUrl } : { modelUrl: '', direct: {} }),
    harness: `${forge.url}/${HARNESS}.git`,
    ...settings,
  });
  writeSecrets(dataDir, { harness: SECRET, forge: SECRET });
  const { keys: k, ...system } = accessConfig(forge, {
    key: 'forge',
    resources: ['acme/shop'],
    sensitive: ['acme/payroll'],
  });
  setupAccess(
    dataDir,
    [{ ...system, ...(keys ? { keys: k } : {}) }],
    ['admin add terminal:alice', ...(sandbox ? ['open terminal:main'] : [])],
  );
  seedTinyLinux(dataDir, lab.dir('tiny-'));
  const env = {
    ...trust,
    HOME: home,
    PATH: `${bin}:${agentPath(lab)}`,
    ANTHROPIC_BASE_URL: lab.modelUrl,
    ANTHROPIC_API_KEY: 'mine',
    MY_OWN_VAR: 'from-machine',
    ...more,
  };
  const args = [...NODE_ARGS, CLI, 'start', '--data-dir', dataDir, '--as', 'alice'];
  return { dataDir, home, start: () => lab.adopt(BrainProcess.launch(process.execPath, args, env)) };
}

const ready = (dataDir: string) => {
  const file = join(dataDir, 'env/state.json');
  return until(
    () => existsSync(file) && !!JSON.parse(readFileSync(file, 'utf8')).current,
    60_000,
    'the shared environment is ready',
  );
};

/** Has the agent run a command and returns the result it saw. */
async function run(b: BrainProcess, command: string): Promise<string> {
  lab.scripts.cmd = bash(command, '做完了');
  const from = lab.mock.requests.length;
  const said = await turn(b, 'SCRIPT:cmd');
  const seen = lab.mock.requests.slice(from).findLast((r) => r.script === 'cmd' && r.lastToolResult !== undefined);
  return seen?.lastToolResult ?? said;
}

before(async () => {
  await lab.start('git', 'openssl', 'curl', 'newuidmap');
  await new Promise<void>((r) => local.listen(0, '127.0.0.1', r));
  forge = new MockForge(lab.dir('forge-'), SECRET);
  await forge.start();
  trust = lab.trust(forge);
  const repo = (name: string, files: Record<string, string>) => {
    const seed = lab.dir('seed-');
    mkdirSync(join(seed, 'env'));
    for (const [path, text] of Object.entries(files)) writeFileSync(join(seed, path), text);
    forge.addRepo(name, seed);
  };
  repo(HARNESS, { 'AGENTS.md': 'BASE-RULE\n', 'env/setup.sh': SETUP });
  repo('acme/shop', { 'AGENTS.md': 'SHOP-RULE\n', 'a.txt': 'shop-code\n' });
  repo('acme/payroll', { 'a.txt': 'payroll-code\n' });
  repo('acme/side', { 'a.txt': 'side-code\n' });
});
after(async () => {
  local.close();
  await lab.close(forge);
});

describe("the team's abilities in direct mode", { timeout: 300_000 }, () => {
  describe('nothing is signed in on the machine', () => {
    let m: Machine;
    let b: BrainProcess;
    before(async () => {
      m = machine({
        ...{ login: false, keys: true },
        settings: { direct: { env: ['WAYLAND_DISPLAY'] } },
        env: { DISPLAY: ':93', WAYLAND_DISPLAY: 'way-93', XDG_CURRENT_DESKTOP: 'GNOME', DESKTOP_SESSION: 'gnome' },
      });
      const tool = join(lab.dir('tool-'), 'orders');
      mkdirSync(tool);
      const manifest = {
        description: '订单系统',
        run: ['node', 'main.mjs'],
        keys: { API_KEY: 'orders' },
        actions: { refund: { description: '退款', access: 'write' } },
      };
      writeFileSync(join(tool, 'tool.json'), JSON.stringify(manifest));
      writeFileSync(join(tool, 'main.mjs'), "console.log('已退款', process.env.API_KEY)");
      writeSecrets(m.dataDir, { orders: SECRET });
      th(m.dataDir, ['tool', 'enable', tool, '--for', 'all', '--yes']);
      b = m.start();
      await ready(m.dataDir);
    });

    it("repositories, commands the team installed and the machine's own are all there; the team's commands can use commands only this machine has", async () => {
      const { port } = local.address() as AddressInfo;
      const out = await run(
        b,
        `th-repo open shop 2>/dev/null; cat projects/shop/a.txt; netcheck; echo "$HOME $MY_OWN_VAR"; mine; curl -s http://127.0.0.1:${port}`,
      );
      assert.match(out, /shop-code/);
      assert.match(out, /netcheck one from-mine/);
      assert.ok(out.includes(`${m.home} from-machine\nfrom-mine\nlocal-service`), out);
      // Using a repository updates it afterwards, and the agent can also ask for that (D-127).
      const mark = join(m.dataDir, 'mirrors/github/acme/shop.git/last-sync');
      writeFileSync(mark, '1000\n');
      await run(b, 'th-repo search shop-code');
      await until(() => readFileSync(mark, 'utf8') !== '1000\n', 10_000, 'updated after the search');
      forge.editFile('acme/shop', 'main', 'new.txt', 'JUST-PUSHED\n');
      const synced = await run(b, 'th-repo sync shop; th-repo search JUST-PUSHED');
      assert.match(synced, /projects\/shop\/new\.txt:1:JUST-PUSHED/);
      // The agent is told which commands run elsewhere, and what it is told is true: they are in team/bin, and see
      // another /etc than the machine's own commands, but the same /tmp.
      const asked = lab.mock.requests.findLast((r) => r.script === 'cmd')?.raw ?? '';
      assert.match(asked, /in a directory ending in `team\/bin`/);
      assert.doesNotMatch(asked, /This is a copy of the team's shared environment/, 'only the sandbox is one');
      const told = await run(
        b,
        `which netcheck; cat /etc/team.conf || echo machine-has-none; f=$(mktemp /tmp/th-XXXXXX); echo same | put-in ../../../$f; cat $f; rm -f $f`,
      );
      assert.match(told, /\/team\/bin\/netcheck\n[\s\S]*machine-has-none\nsame/);
    });

    it("the team's programs can start their own sandbox, even with a cleared environment; with bwrap installed in the thread, the bridge still works", async () => {
      assert.match(await run(b, 'boxed; id -u'), new RegExp(`^from-mine\\n${process.getuid?.()}\\b`));
      b.send('/thread box');
      const install = `printf '#!/bin/sh\\necho topic-bwrap\\n' | put-in bwrap`;
      assert.match(await run(b, `${install}; bwrap; netcheck`), /topic-bwrap\nnetcheck one from-mine/);
      assert.match(await run(b, 'bwrap; netcheck'), /topic-bwrap\nnetcheck one from-mine/, 'the next turn too');
      b.send('/thread main');
    });

    it("the agent leaves the machine's graphical desktop alone, and variables named in direct.env stay", async () => {
      const out = await run(b, "env | grep -E 'DISPLAY|DESKTOP' | sort");
      assert.equal(out.trim(), 'WAYLAND_DISPLAY=way-93\nXDG_CURRENT_DESKTOP=X-Generic');
    });

    it("INV-05: for pushes and API requests the service swaps in the team's credentials and records whose turn it was; the agent never holds the real ones", async () => {
      const seen = forge.requests.length;
      const out = await run(
        b,
        `th-repo open shop 2>/dev/null; cd projects/shop && git checkout -q -b t1 && echo x > b.txt && git add . && git commit -qm change && git push -q origin t1; git log -1 --format='by %an'; git remote get-url origin; curl -s -o /dev/null -w '%{http_code}\\n' ${forge.url}/api/v3/repos/acme/shop/pulls; env`,
      );
      assert.ok(forge.ref('acme/shop', 'refs/heads/t1'), out);
      assert.match(out, /by alice/);
      assert.ok(forge.requests.length > seen);
      assert.ok(!out.includes(SECRET), 'no real credentials in environment variables or addresses');
      const log = rows(m.dataDir, "SELECT * FROM egress_log WHERE action LIKE 'write%'");
      const last = rows(m.dataDir, 'SELECT max(id) AS id FROM turns')[0]?.id;
      assert.ok(log.length && log.every((r) => r.turn_id === last && r.commander === 'terminal:alice'), 'the owner');
      assert.ok(log.every((r) => r.credential === 'forge'));
    });

    it('INV-01: server-side tools work directly, writes need no approval, and credentials are still hidden', async () => {
      const out = await run(b, 'th list; th orders refund');
      assert.match(out, /orders: 订单系统/);
      assert.match(out, /已退款/);
      assert.ok(!out.includes(SECRET));
    });

    it("INV-04: sensitive repositories still go only to the chosen groups; unregistered ones do not get the team's credentials", async () => {
      const probe = (repo: string) =>
        `git ls-remote ${forge.url}/${repo}.git >/dev/null 2>&1 && echo ${repo} yes || echo ${repo} no`;
      const all = `${probe('acme/shop')}; ${probe('acme/payroll')}; ${probe('acme/side')}`;
      assert.match(await run(b, all), /shop yes\nacme\/payroll no\nacme\/side no/);
    });

    it("INV-13: installing something in the shared environment affects only this thread, and the machine's own system does not change", async () => {
      b.send('/thread one');
      assert.match(await run(b, 'install-more; added; netcheck'), /added\nnetcheck changed/);
      assert.match(await run(b, 'added; netcheck'), /added\nnetcheck changed/, 'still there next turn');
      b.send('/thread two');
      assert.match(await run(b, 'added; netcheck'), /not found[\s\S]*netcheck one/);
      assert.equal(existsSync('/usr/local/bin/added'), false);
    });

    it("INV-09: after stopping or killing, no processes are left on the machine or in the team's environment", async () => {
      // Each thread keeps one process that holds the layered team environment; its pid is in team/holder.
      const hold = () =>
        globSync(join(m.dataDir, 's/*/team/holder')).filter((f) => existsSync(`/proc/${readFileSync(f, 'utf8')}`))
          .length;
      const busy = "sleep 299.6161 & netcheck; sh -c 'sleep 299.6161'";
      lab.scripts.slow = bash(busy);
      b.send('SCRIPT:slow');
      await until(() => processesWith('sleep 299.6161').length >= 2, 60_000, 'running');
      assert.ok(hold() > 0);
      b.send(`/click reply:${rows(m.dataDir, 'SELECT max(id) AS id FROM turns')[0]?.id} stop`);
      await until(() => processesWith('sleep 299.6161').length + hold() === 0, 8000, 'was stopped');
      b.send('SCRIPT:slow');
      await until(() => processesWith('sleep 299.6161').length >= 2, 60_000, 'running again');
      b.kill('SIGKILL');
      await b.exited;
      await until(
        () => processesWith('sleep 299.6161').length + hold() === 0,
        5000,
        'nothing left after a kill either',
      );
    });
  });

  it("connected without a credential: repositories are placed with the machine's own git sign-in, and pushing uses it too; other repositories the machine is signed in to still work", async () => {
    const m = machine({ login: true, keys: false });
    const b = m.start();
    await ready(m.dataDir);
    const out = await run(
      b,
      `th-repo open shop 2>/dev/null; cat projects/shop/a.txt; cd projects/shop && git checkout -q -b t2 && echo x > c.txt && git add . && git commit -qm change && git push -q origin t2; git log -1 --format='by %an'; git clone -q ${forge.url}/acme/side.git /tmp/side-$$ && cat /tmp/side-$$/a.txt; rm -rf /tmp/side-$$`,
    );
    assert.match(out, /shop-code/);
    assert.match(out, /by Machine Owner/);
    assert.match(out, /side-code/);
    assert.ok(forge.ref('acme/shop', 'refs/heads/t2'), out);
    b.kill('SIGTERM');
    await b.exited;
  });

  for (const agent of ['claude-code', 'pi'] as const) {
    it(`${agent} with a network line on: model requests use the line, and pushes still get the team's credentials without the line`, async () => {
      const line = new MockLine(lab.dir('line-'));
      await line.start(lab.modelUrl);
      const both = join(lab.dir('ca-'), 'both.pem');
      writeFileSync(both, [forge.caFile, line.caFile].map((f) => readFileSync(f, 'utf8')).join('\n'));
      const { password, ...isp } = ISP;
      const m = machine({
        ...{ login: false, keys: true },
        settings: {
          agent,
          line: { proxy: line.proxy, isp, exit: ISP_EXIT, check: 'http://trace.test/', domains: ['model.test'] },
        },
        env: { ANTHROPIC_BASE_URL: 'https://model.test', NODE_EXTRA_CA_CERTS: both },
      });
      writeSecrets(m.dataDir, { 'line-isp': password });
      const provider = {
        baseUrl: 'https://model.test',
        api: 'anthropic-messages',
        apiKey: 'mine',
        models: [{ id: 'm' }],
      };
      mkdirSync(join(m.home, '.pi/agent'), { recursive: true });
      writeFileSync(join(m.home, '.pi/agent/models.json'), JSON.stringify({ providers: { mine: provider } }));
      const chosen = { defaultProvider: 'mine', defaultModel: 'm' };
      writeFileSync(join(m.home, '.pi/agent/settings.json'), JSON.stringify(chosen));
      const b = m.start();
      await ready(m.dataDir);
      const command = `netcheck; th-repo open shop 2>/dev/null; cd projects/shop && git checkout -q -b ${agent} && echo x > d.txt && git add . && git commit -qm change && git push -q origin ${agent}; env`;
      const tool = agent === 'pi' ? 'bash' : 'Bash';
      lab.scripts[agent] = [{ tool, input: { command, description: 'x' } }, { text: 'OUT<<{{result}}>>' }];
      const said = await turn(b, `SCRIPT:${agent}`);
      assert.match(said, /netcheck one from-mine/);
      assert.ok(forge.ref('acme/shop', `refs/heads/${agent}`), said);
      assert.ok(!said.includes(SECRET));
      assert.ok(line.isp.includes('model.test:443'));
      assert.deepEqual(
        [...new Set(line.isp)].filter((h) => !/^(model|trace)\.test:/.test(h)),
        [],
      );
      b.kill('SIGTERM');
      await b.exited;
      await line.stop();
    });
  }

  it('a superset: every instruction, skill, tool and command the sandboxed agent gets is there in direct mode, with no extra instructions', async () => {
    const both = [true, false].map((sandbox) => machine({ login: false, keys: true, sandbox }));
    const brains = both.map((m) => m.start());
    await Promise.all(both.map((m) => ready(m.dataDir)));
    const seen: Record<'说明' | '技能' | '工具' | '命令', string[]>[] = [];
    for (const b of brains) {
      const out = await run(b, 'ls "$(dirname "$(command -v th)")"; echo ---; ls .claude/skills');
      const [commands = '', skills = ''] = out.split('---').map((x) => x.trim());
      const raw = lab.mock.requests.findLast((r) => r.script === 'cmd' && r.raw?.includes('"tools":[{'))?.raw ?? '';
      const { system, tools } = JSON.parse(raw) as { system: { text: string }[]; tools: { name: string }[] };
      const headings = system.flatMap((x) => x.text.match(/^# .+$/gm) ?? []);
      seen.push({
        说明: headings,
        技能: skills.split('\n'),
        工具: tools.map((t) => t.name),
        命令: commands.split('\n'),
      });
    }
    const [sandbox, direct] = seen as [(typeof seen)[0], (typeof seen)[0]];
    // These only describe what is unusual in the sandbox, which direct mode does not need. Before adding one, make sure
    // direct mode did not simply miss it.
    const only = ['# This machine', 'team-harness-local'];
    for (const what of ['说明', '技能', '工具', '命令'] as const) {
      assert.ok(sandbox[what].length > 0, what);
      const lost = sandbox[what].filter((x) => !direct[what].includes(x) && !only.includes(x));
      assert.deepEqual(lost, [], `direct mode lacks ${what}`);
    }
    assert.deepEqual(
      direct.说明.filter((x) => !sandbox.说明.includes(x)),
      [],
      'direct mode has extra instructions',
    );
    for (const b of brains) b.kill('SIGTERM');
    await Promise.all(brains.map((b) => b.exited));
  });
});
