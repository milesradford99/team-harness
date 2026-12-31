// The firewall that vm.yaml sets up, with the real nft: this test runs that part of its script in a network of its own,
// where a second one plays the computer outside and the network behind it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { withProxy } from './vm.ts';

const YAML = readFileSync(new URL('./vm.yaml', import.meta.url), 'utf8');
/** Any account that is not root, instead of the one of the service. */
const SERVICE = 1234;

/** From the directory for the addresses to loading the rules, with everything below dir. */
function rules(dir: string): string {
  const [from, to] = ['    mkdir -p /etc/team-harness\n', '    systemctl enable nftables; '];
  assert.ok(YAML.includes(from) && YAML.includes(to), 'this part of the script has changed');
  const part = YAML.slice(YAML.indexOf(from), YAML.indexOf(to)).replaceAll(/^ {4}/gm, '');
  return part
    .replaceAll('/etc/', `${dir}/etc/`)
    .replaceAll('/usr/local/sbin/', `${dir}/`)
    .replace('"team-harness" accept', `${SERVICE} accept`);
}

const COMPUTER = `
const { createServer } = require('node:net');
for (const p of [53, 7890, 8080, 17786]) createServer((s) => s.end()).listen(p, '::');
setTimeout(() => {}, 60000);`;
const REACH = `
const { connect } = require('node:net');
Promise.all(process.argv.slice(1).map((at) => new Promise((done) => {
  const [port, host] = [at.split(' ')[1], at.split(' ')[0]];
  const s = connect({ host, port, timeout: 3000 }, () => { s.destroy(); done(at); });
  s.on('error', () => done()).on('timeout', () => { s.destroy(); done(); });
}))).then((all) => console.log(all.filter(Boolean).join('\\n')));`;

it('INV-20: the service reaches the network but no program of the computer outside, except its proxies and DNS', {}, () => {
  const dir = mkdtempSync(join(homedir(), '.th-fence-'));
  mkdirSync(join(dir, 'etc'));
  writeFileSync(join(dir, 'etc/environment'), '');
  writeFileSync(join(dir, 'rules.sh'), `set -euo pipefail\n${rules(dir)}\nnft -f ${dir}/etc/nftables.conf\n`);
  writeFileSync(join(dir, 'computer.cjs'), COMPUTER);
  writeFileSync(join(dir, 'reach.cjs'), REACH);
  // 10.1.1.5 and fd00::5 are the computer; 10.1.1.9 and fd00::9 are a colleague.
  const at = ['192.168.5.2 53', '192.168.5.2 17786', '192.168.5.2 7890', '192.168.5.2 8080', 'fec0::2 8080'].concat(
    ...['10.1.1.5', 'fd00::5', '10.1.1.9', 'fd00::9'].map((a) => [`${a} 7890`, `${a} 8080`]),
  );
  const all = at.map((a) => `'${a}'`).join(' ');
  const node = `'${process.execPath}'`;
  const reach = (who: string) =>
    `echo "== ${who}"; ${who === 'root' ? '' : as} ${node} -e "$(cat ${dir}/reach.cjs)" ${all}`;
  const as = `setpriv --reuid ${SERVICE} --clear-groups`;
  const tell = (v4: string, v6: string, proxies = '7890') =>
    `printf '%s\\n' '{"addresses":[]}' '${v4}' '${v6}' '${proxies}' | bash ${dir}/team-harness-outside`;
  writeFileSync(
    join(dir, 'all.sh'),
    `set -euo pipefail
export PATH=$PATH:/usr/sbin:/sbin
unshare --net ${node} ${dir}/computer.cjs & computer=$!
trap 'kill $computer' EXIT
until [ "$(readlink /proc/$computer/ns/net)" != "$(readlink /proc/self/ns/net)" ]; do sleep 0.05; done
there() { nsenter --net=/proc/$computer/ns/net "$@"; }
ip link set lo up; ip link add eth0 type veth peer name out; ip link set out netns $computer
there ip link set lo up; there ip link set out up; ip link set eth0 up
for a in 192.168.5.2/24 10.1.1.5/32 10.1.1.9/32; do there ip addr add $a dev out; done
for a in fec0::2/64 fd00::5/128 fd00::9/128; do there ip addr add $a dev out nodad; done
ip addr add 192.168.5.15/24 dev eth0; ip addr add fec0::15/64 dev eth0 nodad
ip route add default via 192.168.5.2; ip route add default via fec0::2
until there ss -ltn | grep -q :8080; do sleep 0.05; done
${reach('before')}
bash ${dir}/rules.sh
${tell('10.1.1.5', 'fd00::5')}
${reach('told')}
${reach('root')}
# The next boot.
nft flush ruleset; bash ${dir}/rules.sh
${reach('again')}
# The computer has another address now, and none of IPv6.
${tell('10.1.1.9', '')}
${reach('moved')}
# The proxy of the computer was switched off.
${tell('10.1.1.9', '', '')}
${reach('no proxy')}
`,
  );
  try {
    const args = ['--user', '--map-root-user', '--map-auto', '--net', 'bash', join(dir, 'all.sh')];
    const said = execFileSync('unshare', args, { encoding: 'utf8', timeout: 60_000 });
    const got = Object.fromEntries(
      said
        .split('== ')
        .slice(1)
        .map((part) => {
          const [who = '', ...reached] = part.trim().split('\n');
          return [who, reached];
        }),
    );
    assert.deepEqual([got.before, got.root], [at, at], 'without the rules, or as another account, all is reached');
    const ok = ['192.168.5.2 53', '192.168.5.2 17786', '192.168.5.2 7890'];
    const told = [...ok, '10.1.1.9 7890', '10.1.1.9 8080', 'fd00::9 7890', 'fd00::9 8080'];
    assert.deepEqual([got.told, got.again], [told, told]);
    const v6 = ['fd00::5 7890', 'fd00::5 8080', 'fd00::9 7890', 'fd00::9 8080'];
    const moved = ['10.1.1.5 7890', '10.1.1.5 8080', ...v6];
    assert.deepEqual(got.moved, [...ok, ...moved]);
    assert.deepEqual(got['no proxy'], [...ok.slice(0, 2), ...moved]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('the service gets the proxy set outside now, and starts again only if it has read another one', () => {
  const dir = mkdtempSync(join(homedir(), '.th-proxy-'));
  const [from, to] = ['cd /etc/team-harness\n    { grep', '    touch /var/lib/team-harness-ready'];
  assert.ok(YAML.includes(from) && YAML.includes(to), 'this part of the script has changed');
  const part = YAML.slice(YAML.indexOf(from), YAML.indexOf(to)).replace('id -u team-harness', 'id -u');
  mkdirSync(join(dir, 'etc/team-harness'), { recursive: true });
  const environment = join(dir, 'etc/environment');
  const run = (before: string) => {
    const script = `set -euo pipefail\nrunuser() { echo "$*"; }\n${before}${part}`.replaceAll('/etc/', `${dir}/etc/`);
    const again = /try-restart team-harness/.test(execFileSync('bash', ['-c', script], { encoding: 'utf8' }));
    return [readFileSync(join(dir, 'etc/team-harness/proxy.env'), 'utf8').trim().split('\n').filter(Boolean), again];
  };
  /** What Lima writes when the virtual machine starts, after what it wrote before was removed. */
  const boot = (lines: string) => {
    execFileSync('sed', ['-i', '/#LIMA-START/,/#LIMA-END/d', environment]);
    writeFileSync(environment, `${readFileSync(environment, 'utf8')}#LIMA-START\n${lines}#LIMA-END\n`);
    return run('');
  };
  const both = (port: number) => {
    const at = `http://192.168.5.2:${port}`;
    return { HTTPS_PROXY: at, HTTP_PROXY: at, http_proxy: at, https_proxy: at };
  };
  const lines = (port: number) => Object.entries(both(port)).map((e) => e.join('='));
  const sorted = (l: string[]) =>
    execFileSync('sort', { input: l.join('\n'), encoding: 'utf8' })
      .trim()
      .split('\n');
  try {
    writeFileSync(environment, 'PATH="/usr/bin"\n');
    const own = [...lines(17786), 'NO_PROXY=localhost,127.0.0.1,::1', 'no_proxy=localhost,127.0.0.1,::1'];
    assert.deepEqual(boot(`${lines(7890).join('\n')}\nno_proxy=a\n`), [sorted([...lines(7890), 'no_proxy=a']), false]);
    assert.deepEqual(run(withProxy()), [sorted(own), true], 'started by a version that set that of the computer');
    assert.deepEqual(run(withProxy()), [sorted(own), false], 'the same again');
    assert.deepEqual(boot(`${own.join('\n')}\n`), [sorted(own), false], 'it is the same as from Lima');
    assert.equal(
      readFileSync(environment, 'utf8'),
      `PATH="/usr/bin"\n#LIMA-START\n${own.join('\n')}\n#LIMA-END\n`,
      'nothing piles up',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
