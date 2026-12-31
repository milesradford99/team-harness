// Stops all processes of a turn on the computer (INV-09). Follows parents and children first; those that left their
// parent are recognized by the number in their environment variables.
// Windows uses the system's taskkill, which only knows parents and children and cannot find those that left.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** Put into the environment when starting the agent, and all its descendants carry it. */
export const MARK = 'TEAM_HARNESS_RUN';

interface Row {
  pid: number;
  parent: number;
  mine: boolean;
}

function linux(mark: string): Row[] {
  return readdirSync('/proc').flatMap((d) => {
    if (!/^\d+$/.test(d)) return [];
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      let mine = false;
      try {
        mine = readFileSync(`/proc/${d}/environ`, 'latin1').split('\0').includes(mark);
      } catch {}
      return [{ pid: Number(d), parent, mine }];
    } catch {
      return [];
    }
  });
}

function mac(mark: string): Row[] {
  const out = execFileSync('ps', ['-axEww', '-o', 'pid=,ppid=,command='], { maxBuffer: 64 * 1024 * 1024 });
  return out
    .toString('latin1')
    .split('\n')
    .flatMap((l) => {
      const [, pid, parent, command = ''] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l) ?? [];
      return pid ? [{ pid: Number(pid), parent: Number(parent), mine: command.includes(mark) }] : [];
    });
}

export function stopAll(root: number, run: string) {
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(root), '/T', '/F'], { stdio: 'ignore' });
    } catch {}
    return;
  }
  const mark = `${MARK}=${run}`;
  const list = process.platform === 'linux' ? linux : mac;
  const signal = (pid: number, s: NodeJS.Signals) => {
    try {
      process.kill(pid, s);
    } catch {}
  };
  // Pauses them before killing, so no new ones appear while counting.
  const seen = new Set([root]);
  signal(root, 'SIGSTOP');
  for (let grew = true; grew; ) {
    grew = false;
    for (const { pid, parent, mine } of list(mark)) {
      if (seen.has(pid) || pid === process.pid || !(mine || seen.has(parent))) continue;
      seen.add(pid);
      signal(pid, 'SIGSTOP');
      grew = true;
    }
  }
  for (const pid of seen) signal(pid, 'SIGKILL');
}
