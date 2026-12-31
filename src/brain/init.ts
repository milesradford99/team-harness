// The mode and agent given on the command line: stored as the configuration on first use; the rest is filled in on the
// web page (D-63).
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { readSettings, type Settings, whyDirect, writeSettings } from '../config/index.ts';
import { tr } from '../lang/index.ts';

export interface InitFlags {
  /** Direct mode: no sandbox, gateway or approvals. */
  direct?: boolean | undefined;
  agent?: string | undefined;
  /** In direct mode every thread works in this directory. */
  dir?: string | undefined;
}

/** Returns what to include when the configuration is first stored. A data directory can only have one mode. */
export function prepare(dataDir: string, f: InitFlags): Pick<Settings, 'agent'> {
  const agent = f.agent ? { agent: f.agent as NonNullable<Settings['agent']> } : {};
  if (!f.direct && !f.dir && !f.agent) return {};
  const old = readSettings(dataDir);
  if (f.direct && old && !old.direct) {
    throw new Error(
      tr`The data directory ${dataDir} is already used in sandbox mode. Run team-harness to open the admin console and switch the first bot to direct mode under "Bots".`,
    );
  }
  if (f.dir && !f.direct && !old?.direct) throw new Error(tr`--dir can only be used together with --direct.`);
  const why = !f.direct && !old?.direct && whyDirect(agent.agent);
  if (why) {
    const how = old
      ? tr`Open the admin console, switch the first bot to direct mode under "Bots", and choose it there.`
      : tr`Add --direct.`;
    throw new Error(`${why}${how}`);
  }
  if (!old && !f.direct) return agent;
  const direct =
    f.direct || old?.direct ? { direct: { ...old?.direct, ...(f.dir ? { dir: resolve(f.dir) } : {}) } } : {};
  mkdirSync(dataDir, { recursive: true });
  writeSettings(dataDir, { channel: 'terminal', ...old, ...agent, ...direct });
  return agent;
}
