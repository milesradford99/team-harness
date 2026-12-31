// Tests run in a network without internet access: only this machine is reachable, and any download fails at once.
// The kernel guarantees it, not good intentions.
// It guards against silent downloads: a dozen scenarios once each fetched Ubuntu and Node in the background,
// several GB per full run, and since every test passed nobody noticed.
// bwrap --unshare-net does not work here: setuid programs have no effect inside it, which breaks the newuidmap
// that building the shared environment needs.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { networkInterfaces, userInfo } from 'node:os';

/**
 * A dummy network card inside that leads nowhere: some tests need this machine's internal address and would be
 * skipped without one.
 */
const LAN = 'th-lan';

/**
 * Be root in the new network for a moment: bring up loopback, add the dummy card, provide a working newuidmap and a
 * subuid with one id less, then become ourselves again.
 */
const INSIDE = `set -e
uid=$1 gid=$2 name=$3; shift 3
PATH=$PATH:/usr/sbin:/sbin
ip link set lo up
ip link add ${LAN} type dummy
ip addr add 10.213.77.1/24 dev ${LAN}
ip link set ${LAN} up
mount -t tmpfs -o mode=755 tmpfs /mnt
for f in newuidmap newgidmap; do
  real=$(command -v $f); cp "$real" /mnt/$f; chmod 4755 /mnt/$f; mount --bind /mnt/$f "$real"
done
for f in subuid subgid; do echo "$name:$1:$2" > /mnt/$f; chmod 644 /mnt/$f; mount --bind /mnt/$f /etc/$f; shift 2; done
exec setpriv --pdeathsig TERM --reuid "$uid" --regid "$gid" --keep-groups --inh-caps=-all --ambient-caps=-all "$@"`;

/** The range of ids the system gave this user: the first one and how many. */
function range(file: string): [from: number, count: number] {
  const { username, uid } = userInfo();
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((l) => l.startsWith(`${username}:`) || l.startsWith(`${uid}:`));
  const [, from, count] = line?.split(':') ?? [];
  if (!from || !count) throw new Error(`${file} gives no ids to ${username}`);
  return [Number(from), Number(count)];
}

/** Already without internet access: in the isolation of test:mutate, or already started by this file. */
const isOffline = () => Object.keys(networkInterfaces()).every((name) => name === 'lo' || name === LAN);

/**
 * Runs this command again without internet access and returns the exit code. Returns undefined when already
 * offline; the caller then carries on.
 */
export async function offline(command: string[]): Promise<number | undefined> {
  if (isOffline()) return undefined;
  const { uid, gid, username } = userInfo();
  const [uids, gids] = [range('/etc/subuid'), range('/etc/subgid')];
  // The first id becomes root inside; the rest is left to the tests.
  const rest = [uids, gids].flatMap(([from, count]) => [from + 1, count - 1]);
  // The newuidmap outside has to assign the ids. The inside says when it is ready and waits; stdin lets it go
  // on, as the tests do not read it anyway.
  const enter = 'echo >&3; exec 3>&-; read -r _ && exec setpriv --reuid 0 --regid 0 --keep-groups sh -c "$@"';
  const words = [enter, 'sh', INSIDE, 'sh', uid, gid, username, ...rest, ...command].map(String);
  const child: ChildProcess = spawn('unshare', ['--user', '--net', '--mount', '--keep-caps', 'sh', '-c', ...words], {
    stdio: ['pipe', 'inherit', 'inherit', 'pipe'],
  });
  const exited = new Promise<number>((done, fail) => {
    child.on('error', fail);
    child.on('exit', (code) => done(code ?? 1));
  });
  const ready = new Promise<boolean>((done) => {
    child.stdio[3]?.once('data', () => done(true)).once('end', () => done(false));
  });
  if (!(await Promise.race([ready, exited.then(() => false)]))) return exited;
  const map = ([from, count]: [number, number], own: number) =>
    [child.pid, 0, from, 1, own, own, 1, from + 1, from + 1, count - 1].map(String);
  execFileSync('newuidmap', map(uids, uid));
  execFileSync('newgidmap', map(gids, gid));
  child.stdin?.end('\n');
  return exited;
}
