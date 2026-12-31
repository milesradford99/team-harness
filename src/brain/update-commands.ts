// team-harness update and rollback: the same as the "Updates" page of the admin console (update.ts).
import { gitSource, Versions } from '../config/index.ts';
import { plural, tr } from '../lang/index.ts';
import { systemService } from './service.ts';
import type { State } from './state.ts';
import { type Changed, rollback, update } from './update.ts';

const say = (step: string) => console.log(step);

function versionsHere(): Versions {
  const versions = Versions.here();
  if (!versions)
    throw new Error(
      tr`This installation does not support updates and rollbacks. Run ./install.sh in the source directory to install it again.`,
    );
  return versions;
}

const told = ({ to, notes }: Changed) =>
  [tr`Switched to version ${to.id}.`, ...notes.map((n) => tr`Note: ${n}`)].join('\n');

export async function updateCommand(state: State): Promise<string> {
  const versions = versionsHere();
  const source = await gitSource(versions.source);
  if (!source)
    throw new Error(
      tr`Where to update from is not recorded. Clone the source from the git repository and run ./install.sh again.`,
    );
  say(tr`Checking ${source.name}`);
  const v = await source.latest(versions.current?.commit);
  if (!v.newer) return tr`Version ${versions.current?.id} is already the latest.`;
  console.log(tr`Latest version ${v.id}${v.total ? tr`, with ${v.total} ${plural(v.total, 'change')}` : ''}:`);
  for (const c of v.changes) console.log(`  ${c.commit.slice(0, 7)} ${c.subject}`);
  if (v.aside)
    console.log(tr`Note: the current version is not on the default branch; after the update its own changes are gone.`);
  return told(await update({ state, runner: systemService, versions, source, say }, v));
}

export async function rollbackCommand(state: State, id?: string): Promise<string> {
  const versions = versionsHere();
  const to = id ?? versions.before()?.id;
  if (!to) throw new Error(tr`There is no earlier installed version to roll back to.`);
  try {
    return told(await rollback({ state, runner: systemService, versions, say }, to));
  } catch (e) {
    if (versions.find(to)) throw e;
    throw new Error(
      tr`${(e as Error).message}Installed versions: ${versions
        .list()
        .map((v) => v.id)
        .join(tr`, `)}`,
    );
  }
}
