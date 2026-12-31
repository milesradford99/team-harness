// Local projects (D-87): without a remote repository and kept by the service. View, download, delete and restore them,
// or move them to a connected code platform.
import { HARNESS, KEPT_DAYS, LOCAL, type Project, Projects } from '../../../config/index.ts';
import { createSystems, gitAccess, Issuers } from '../../../gateway/index.ts';
import { tr } from '../../../lang/index.ts';
import { type Act, grantsOf, type Visit, type Web } from '../context.ts';
import { keyOf, resourcesOf } from '../data.ts';
import { type Html, html, stamp, table, trHtml } from '../html.ts';
import { button, careful, form, press, select } from '../ui.ts';
import { card, empty, facts, Names, pad, tag } from './parts.ts';

const DAY_MS = 24 * 3600_000;
const ref = (name: string) => ({ system: LOCAL, name });
const projectsOf = (w: Web) => new Projects(w.state.dataDir);

export const levelTag = (sensitive: boolean) => (sensitive ? tag(tr`Sensitive`, 'warn') : tag(tr`Business`));
const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const download = (name: string) =>
  html`<a class="btn quiet mini" href="file/project?name=${name}" download>${tr`Download the code`}</a>`;

function stateOf(p: Project, sensitive: boolean | undefined): Html {
  if (p.deleted) return tag(tr`Deleted, can be restored within ${KEPT_DAYS} days`, 'warn');
  // The service exited while it was being created: the code is empty, and once deleted the name can be used again.
  if (sensitive === undefined) return tag(tr`Creation not completed`, 'warn');
  if (p.moved) return tag(tr`Moved to ${p.moved.repo}`);
  return p.name === HARNESS ? tag(tr`Harness repository`) : levelTag(sensitive);
}

function actionOf({ name, deleted }: Project, ready: boolean): Html {
  if (name === HARNESS) return download(name);
  if (deleted) return press('project-restore', tr`Resume`, { kind: 'quiet mini', with: { name } });
  return ready ? download(name) : press('project-delete', tr`Delete`, { kind: 'no mini', with: { name } });
}

export async function projectsCard(w: Web): Promise<Html> {
  const all = projectsOf(w);
  const names = new Names(w);
  const list = all.list().sort((a, b) => b.at - a.at);
  const known = new Map(resourcesOf(w).flatMap((r) => (r.system === LOCAL ? [[r.name, r.sensitive]] : [])));
  const rows = await Promise.all(
    list.map(async (p) => [
      html`${!known.has(p.name) ? p.name : html`<a href="repos/${encodeURIComponent(`${LOCAL}/${p.name}`)}">${p.name}</a>`}<div class="soft small">${p.about}</div>`,
      names.link(keyOf(p.by)),
      stamp(p.at),
      stateOf(p, known.get(p.name)),
      sizeText(await all.size(p.name)),
      actionOf(p, known.has(p.name)),
    ]),
  );
  const none = empty(
    tr`No local projects yet`,
    tr`Projects agents create from scratch without a remote repository are shown here.`,
  );
  return card(
    tr`Local projects`,
    html`${table([tr`Project`, tr`Requester`, tr`Created`, tr`Status`, tr`#Size`, ''], rows, none)}${rows.length > 0 && pad(html`<p class="soft small">${trHtml`They have no remote repository and exist only on this machine. Include <code>${all.root}</code> in your backups.`}</p>`)}`,
  );
}

/** Where they can be moved: repositories registered one by one on connected platforms. */
function targets(w: Web): string[] {
  const git = new Set(
    createSystems(w.state.db)
      .list()
      .flatMap((s) => (s.git !== undefined && !s.off ? [s.name] : [])),
  );
  return resourcesOf(w).flatMap((r) => (git.has(r.system) && !r.name.endsWith('/*') ? [r.id] : []));
}

/** What the page of a repository has in addition for a local project. */
export async function projectCard(w: Web, name: string): Promise<Html | false> {
  const all = projectsOf(w);
  const p = all.get(name);
  if (!p) return false;
  const to = targets(w);
  const harness = name === HARNESS;
  const move = harness
    ? html`<p><a href="guide/harness">${tr`Edit the team rules, or move it to a code platform`}</a></p>`
    : to.length > 0
      ? form(
          'project-move',
          tr`Moving`,
          html`<div class="line"><input type="hidden" name="name" value="${name}">${select(
            'to',
            tr`Move to a remote repository`,
            to.map((id) => [id, id]),
          )}${button(tr`Start moving`, 'quiet')}</div><p class="soft small">${tr`Choose an empty repository. The whole history and all access move along, and running threads use the new address automatically.`}</p>`,
        )
      : html`<p class="soft small">${tr`Once a code platform is connected with an empty repository, this project can be moved there.`}</p>`;
  return card(
    tr`Local project`,
    pad(
      facts([
        [tr`Purpose`, p.about],
        [tr`Requester`, new Names(w).link(keyOf(p.by))],
        [tr`Created`, stamp(p.at)],
        [tr`Size`, sizeText(await all.size(name))],
        [tr`Kept in`, p.moved ? tr`Moved to ${p.moved.repo}` : tr`only on this machine`],
      ]),
      html`<div class="end">${download(name)}</div>`,
      !p.moved && html`<div style="margin-top:20px">${move}</div>`,
    ),
    !harness &&
      careful(
        tr`Delete the project`,
        tr`Once deleted, threads can no longer read or write this project. It can be restored under "Repositories" within ${KEPT_DAYS} days and is deleted for good after that.`,
        press('project-delete', tr`Delete the project`, { kind: 'no mini', with: { name } }),
      ),
  );
}

export async function projectZip(w: Web, { q }: Visit) {
  const name = q.get('name') ?? '';
  const all = projectsOf(w);
  const body = all.get(name) && (await all.archive(name));
  return body ? { name: `${name}.zip`, body } : undefined;
}

/** The Harness repository is moved in the setup wizard and cannot be deleted on its own either. */
function ordinary(name: string) {
  if (name === HARNESS) throw new Error(tr`Change the Harness repository under "General settings".`);
}

async function move(w: Web, name: string, id: string) {
  ordinary(name);
  const { db, secrets } = w.state;
  const target = resourcesOf(w).find((r) => r.id === id && targets(w).includes(id));
  if (!target) throw new Error(tr`Choose a connected repository.`);
  const grants = grantsOf(w);
  if (grants.isSensitive(ref(name)) && !target.sensitive) {
    throw new Error(
      tr`Cannot move it: this project is sensitive and the target is a business repository, so all groups could read it. Choose a sensitive repository.`,
    );
  }
  const issuers = new Issuers(secrets.forGateway);
  const source = await gitAccess(createSystems(db), issuers, target, 'write');
  if (!source?.header)
    throw new Error(
      tr`Cannot move it: ${target.system} has no credential for writing. Add one under "External tools".`,
    );
  await projectsOf(w).move(name, { repo: id, ...source });
  grants.carry(ref(name), target);
}

export const projectActs: Record<string, Act> = {
  'project-delete': (w, f) => {
    const name = f.get('name');
    ordinary(name);
    const grants = grantsOf(w);
    projectsOf(w).remove(name, grants.isSensitive(ref(name)));
    grants.setLevel(ref(name), undefined);
    return { go: 'repos', good: tr`Deleted the project ${name}. It can be restored within ${KEPT_DAYS} days.` };
  },
  'project-restore': (w, f) => {
    const name = f.get('name');
    const old = projectsOf(w).get(name)?.deleted;
    // After the period it may be cleaned up at any time and is not restored any more.
    if (!old || Date.now() - old.at > KEPT_DAYS * DAY_MS)
      return { bad: tr`This project does not exist or can no longer be restored.` };
    projectsOf(w).restore(name);
    grantsOf(w).setLevel(ref(name), old.sensitive ? 'sensitive' : 'business');
    return { good: tr`Restored the project ${name}, effective immediately.` };
  },
  'project-move': async (w, f) => {
    const [name, to] = [f.get('name'), f.get('to')];
    await move(w, name, to);
    return {
      good: tr`Moved the project ${name} to ${to}. The old address points to the new repository automatically.`,
    };
  },
};
