// team-harness connect: connects a system. It lists what will be allowed, runs the attack cases, and takes effect only
// after an admin confirms (D-54, D-57).
import { readFileSync } from 'node:fs';
import type { Secrets } from '../config/index.ts';
import {
  configOf,
  createSystems,
  feishuSystem,
  PRESETS,
  parseSystem,
  presetSystem,
  probe,
  type SystemConfig,
} from '../gateway/index.ts';
import { tr } from '../lang/index.ts';
import type { Grants } from '../policy/index.ts';
import { describe, refuseBad, superuserProblem, useSystem } from './access-config.ts';
import { Prompt } from './prompt.ts';
import type { State } from './state.ts';

export type AccessFlags = {
  yes?: boolean | undefined;
  print?: boolean | undefined;
  superuser?: boolean | undefined;
  off?: string | undefined;
  on?: string | undefined;
  remove?: string | undefined;
  export?: string | undefined;
  days?: string | undefined;
  /** The following are only for the built-in presets; separated by commas. */
  host?: string | undefined;
  repos?: string | undefined;
  sensitive?: string | undefined;
  key?: string | undefined;
  'read-key'?: string | undefined;
  'app-id'?: string | undefined;
  'git-user'?: string | undefined;
};

const list = (v: string | undefined) => (v ?? '').split(/[,，\s]+/).filter(Boolean);

/**
 * If the first word is the name of a built-in platform its preset is used; otherwise it is the path of a configuration
 * file.
 */
function readConfig(what: string, f: AccessFlags): SystemConfig {
  if (what === 'feishu') {
    if (!f['app-id'])
      throw new Error(tr`--app-id is missing. Create a separate Feishu app for documents and give its App ID.`);
    const [host] = list(f.host);
    return feishuSystem({ appId: f['app-id'], ...(f.key ? { key: f.key } : {}), ...(host ? { host } : {}) });
  }
  const kind = PRESETS.find((p) => p === what);
  if (!kind) return parseSystem(JSON.parse(readFileSync(what, 'utf8')));
  const resources = list(f.repos);
  const sensitive = list(f.sensitive);
  if (!resources.length && !sensitive.length) {
    throw new Error(tr`--repos is missing. Example: --repos shop/order-service; for a whole group: --repos 'shop/*'.`);
  }
  return presetSystem(kind, {
    hosts: list(f.host),
    resources,
    sensitive,
    ...(f.key ? { key: f.key } : {}),
    ...(f['read-key'] ? { readKey: f['read-key'] } : {}),
    ...(f['app-id'] ? { appId: f['app-id'] } : {}),
    ...(f['git-user'] ? { gitUser: f['git-user'] } : {}),
  });
}

/**
 * An admin confirms; returns the configuration to connect, or undefined if not confirmed. A super account needs one
 * more confirmation, which --yes cannot skip.
 */
async function agree(c: SystemConfig, secrets: Secrets, leaks: string[], yes = false) {
  if (yes && !c.superuser) return c;
  const prompt = new Prompt();
  try {
    if (!c.superuser) {
      if (!(await prompt.confirm(tr`Connect this system`))) return undefined;
      // Code platforms may not use super accounts; for other systems it cannot be told, so the only way is to ask.
      const ask = !c.git && !c.issue && c.keys;
      if (!ask || !(await prompt.confirm(tr`Is this credential an administrator account of the target system`)))
        return c;
    }
    const problem = superuserProblem(c, secrets, leaks);
    if (problem) throw new Error(problem);
    console.log(
      tr`This credential is a super account, and the list above is the only restriction. If the list is wrong, members with write access may reach things outside it.`,
    );
    const same = (await prompt.ask(tr`Enter the name of the system, ${c.name}, to confirm`)) === c.name;
    return same ? { ...c, superuser: true } : undefined;
  } finally {
    prompt.close();
  }
}

/**
 * For systems already connected: print the configuration, disconnect, disable, resume, list. Returns undefined for
 * anything else.
 */
function manage(
  state: State,
  grants: Grants,
  by: string,
  what: string | undefined,
  f: AccessFlags,
): string | undefined {
  const systems = createSystems(state.db);
  if (f.export) {
    const c = systems.get(f.export);
    return c ? JSON.stringify(configOf(c), null, 2) : tr`The system ${f.export} is not connected.`;
  }
  if (f.remove) {
    if (!systems.remove(f.remove, by)) return tr`The system ${f.remove} is not connected.`;
    grants.unregister(f.remove);
    return tr`Removed the system ${f.remove}.`;
  }
  const toggle = f.off ?? f.on;
  if (toggle) {
    if (!systems.setOff(toggle, f.off !== undefined, by)) return tr`The system ${toggle} is not connected.`;
    return f.off
      ? tr`Disabled ${toggle}, effective immediately. If the credential has leaked, revoke it in that system as well.`
      : tr`Enabled ${toggle} again.`;
  }
  if (what) return undefined;
  const all = systems.list().map((c) => describe(c, state.secrets));
  return (
    all.join('\n') ||
    tr`No system is connected yet. Built in: ${[...PRESETS, 'feishu'].join(tr`, `)}. For other systems see docs/guides/access.en.md.`
  );
}

export async function connect(state: State, grants: Grants, by: string, what: string | undefined, f: AccessFlags) {
  const managed = manage(state, grants, by, what, f);
  if (managed !== undefined || !what) return managed;
  const c = parseSystem({ ...readConfig(what, f), ...(f.superuser ? { superuser: true } : {}) });
  if (f.print) return JSON.stringify(c, null, 2);
  refuseBad(c);
  console.log(describe(c, state.secrets));
  const leaks = probe(c);
  for (const l of leaks) console.log(tr`  ! Attack case not blocked: ${l}`);
  if (!leaks.length) console.log(tr`  ✓ All attack cases are blocked`);
  const agreed = await agree(c, state.secrets, leaks, f.yes);
  if (!agreed) return tr`Canceled; not connected.`;
  useSystem(state.db, agreed, by);
  return tr`Connected ${c.name}, effective immediately. Run team-harness doctor to check the connection.`;
}
