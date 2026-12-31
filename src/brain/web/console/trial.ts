// Trying out branches and PRs that are not merged yet (D-94): lists them, installs one and switches to it. Switching
// back is a rollback, in version.ts.
import type { Branch } from '../../../config/index.ts';
import { plural, tr } from '../../../lang/index.ts';
import { update } from '../../update.ts';
import type { Act, Part, Web } from '../context.ts';
import { type Html, html, stamp, table, trHtml } from '../html.ts';
import { careful, more, press, row, rows } from '../ui.ts';
import { chip, empty, pad } from './parts.ts';
import { checkLatest, code, effect, run, trialName } from './version.ts';

const FRESH_MS = 60_000;

/**
 * Checks for the latest version first: branches are compared with the default branch, and two fetches must not write to
 * the same repository at once.
 */
function checkBranches(w: Web): Promise<Branch[] | Error> | undefined {
  const { source, branches } = w;
  if (!source) return undefined;
  if (branches && Date.now() - branches.at < FRESH_MS) return branches.value;
  const look = async () => {
    const latest = await checkLatest(w);
    return latest instanceof Error ? latest : source.branches();
  };
  const value = look().catch((e: Error) => e);
  w.branches = { at: Date.now(), value };
  return value;
}

function listed(w: Web, list: Branch[]): Html {
  const now = w.versions?.current?.id;
  const line = (b: Branch) => {
    const differ = tr`${b.ahead} ${plural(b.ahead, 'change')} ahead of the default branch${b.behind ? tr`, ${b.behind} behind` : ''}`;
    const lacks = b.behind ? tr`It lacks ${b.behind} ${plural(b.behind, 'change')} of the default branch. ` : '';
    return [
      html`${b.pr && html`<b class="keep">PR #${b.pr}</b>`}<div class="clip">${b.name}</div>`,
      html`<div class="clip">${b.subject}</div><div class="soft small">${code(b.commit)} ${differ}</div>`,
      stamp(b.at),
      b.id === now
        ? chip('ok', tr`Current version`)
        : careful(
            tr`Try out`,
            tr`Installs this branch and restarts the service. ${lacks}${effect(w)}`,
            press('try', tr`Start trying it out`, {
              kind: 'mini',
              with: { name: b.name, id: b.id },
              busy: tr`Starting now`,
            }),
          ),
    ];
  };
  return table([tr`Branch`, tr`Last change`, tr`Committed`, ''], list.map(line), '');
}

export const branchesPart: Part = async (w) => {
  const got = await checkBranches(w);
  if (!got) return html``;
  if (got instanceof Error) {
    const action = press('version-check', tr`Retry`, { kind: 'quiet mini', busy: tr`Checking` });
    return rows([row({ lamp: 'bad', title: tr`Cannot read the branches`, note: got.message, action })]);
  }
  if (!got.length)
    return empty(
      tr`There are no branches to try out`,
      tr`Changes that are not merged into the default branch yet are listed here.`,
    );
  // Branches of closed PRs are often left over, and mixed in they make things hard to find.
  const [prs, others] = [got.filter((b) => b.open), got.filter((b) => !b.open)];
  const home = w.versions?.home?.id;
  return html`${pad(html`<p class="small">${trHtml`The code in these branches is not merged yet and can use all credentials of Team Harness while it runs, so only try changes you trust. You can go back to version ${home} at any time and keep the data from the trial; if you chose a newly added setting while trying it out, change it back first.`}</p>`)}
${prs.length > 0 && listed(w, prs)}${others.length > 0 && (prs.length ? pad(more(tr`Other branches (${others.length})`, listed(w, others))) : listed(w, others))}`;
};

export const trialActs: Record<string, Act> = {
  try: async (w, f) => {
    const { source, branches } = w;
    const got = await branches?.value;
    // Only installs the commit that was seen on the page.
    const b = Array.isArray(got) && got.find((x) => x.name === f.get('name') && x.id === f.get('id'));
    if (!source || !b)
      return { go: 'version', bad: tr`This branch has new changes or was deleted. Look at it and try again.` };
    const trial = { branch: b.name, ...(b.pr ? { pr: b.pr } : {}) };
    return run(w, tr`Installing ${trialName(trial)}`, (o) => update({ ...o, source }, b, trial));
  },
};
