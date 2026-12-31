// Kills all processes of a turn (INV-09). The Linux sandbox has a process namespace of its own: kill the group outside
// and everything inside is gone. Direct mode does not have that, and commands run by the agent start process
// groups of their own, so they have to be found one by one from parent to child. Those that have left
// their parent cannot be found this way (such as nohup when the outer shell exits first); the system service cleans
// them up when it stops.
import { readdirSync, readFileSync } from 'node:fs';

/** The parent of every process. */
function parents(): [pid: number, parent: number][] {
  return readdirSync('/proc').flatMap((d): [number, number][] => {
    if (!/^\d+$/.test(d)) return [];
    try {
      // The second field is the process name, which may contain spaces and parentheses, so count from the last closing
      // one.
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      return [[Number(d), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])]];
    } catch {
      return [];
    }
  });
}

/** leader is the leader of the agent's process group. */
export function killTurn(leader: number, sandboxed: boolean) {
  if (!sandboxed) return killTree(leader);
  try {
    process.kill(-leader, 'SIGKILL');
  } catch {}
}

/**
 * Before exiting, kills every process it started. srt only notes the socat it starts once that is ready, and does not
 * clean it up if the exit comes before then (INV-09).
 */
export function killChildren() {
  for (const [pid, parent] of parents()) if (parent === process.pid) killTree(pid);
}

/** Kills a process and all its descendants. Pause them first, so that no new ones appear while counting. */
function killTree(root: number) {
  const signal = (pid: number, s: NodeJS.Signals) => {
    try {
      process.kill(pid, s);
    } catch {}
  };
  const seen = new Set([root]);
  signal(root, 'SIGSTOP');
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, parent] of parents()) {
      if (!seen.has(parent) || seen.has(pid)) continue;
      seen.add(pid);
      signal(pid, 'SIGSTOP');
      grew = true;
    }
  }
  for (const pid of seen) signal(pid, 'SIGKILL');
}
