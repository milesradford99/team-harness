// An extra choice for code platforms in direct mode: uses this machine's own git login without entering credentials
// (D-86). Only the repositories are entered, and each is connected to once on the spot.
import { type Preset, SITES } from '../../gateway/index.ts';
import { plural, tr } from '../../lang/index.ts';
import { checkOwnRepos } from '../own-repos.ts';
import { type Act, hasSandboxed, type Web } from './context.ts';
import { after } from './guide.ts';
import { type Html, html } from './html.ts';
import { connectRepos, dropPlan, PLATFORM_NAMES, type Plan, platformOf, repoConfig, systemsOf } from './repos.ts';
import { area, button, form, sheet } from './ui.ts';

export function ownReposPage(w: Web, kind: Preset, host: string, keep: Record<string, string>): Html {
  const old = systemsOf(w).find((s) => s.name === kind);
  const now = (list: string[] | undefined) => list?.join('\n') ?? '';
  return sheet(
    html`<h2>${tr`Use this machine's git login`}</h2><p class="soft">${tr`Suitable if this machine can already pull and push these repositories. Only available while all bots use direct mode; credentials are needed when changing to sandbox mode.`}</p>`,
    form(
      'code-own',
      tr`Connecting to the repositories one by one`,
      html`<input type="hidden" name="on" value="${kind}"><input type="hidden" name="host" value="${host}">${area('repos', tr`Repositories`, { value: keep.repos ?? now(old?.resources), hint: tr`One per line, the part after ${host}/, for example acme/order-service.` })}
${area('sensitive', tr`Sensitive repositories (optional)`, { value: keep.sensitive ?? now(old?.sensitive), hint: tr`Only the groups named can read them.` })}
<div class="end">${button(tr`Verify and connect`)}</div>`,
    ),
  );
}

const lines = (text: string) => [...new Set(text.split(/[\s,，]+/).filter(Boolean))];

export const connectOwn: Act = async (w, f) => {
  const kind = platformOf(f.get('on')) ?? 'github';
  const plan: Plan = { kind, host: f.get('host') || SITES[kind], own: true };
  const back = { go: `guide/code?on=${kind}&by=machine&host=${plan.host}`, keep: f.keep('repos', 'sensitive') };
  if (hasSandboxed(w)) return { ...back, bad: tr`Sandbox mode needs credentials.` };
  const [plain, sensitive] = [lines(f.get('repos')), lines(f.get('sensitive'))];
  if (!plain.length && !sensitive.length) return { ...back, bad: tr`Enter at least one repository.` };
  try {
    const { problems } = await checkOwnRepos(repoConfig(plan, plain, sensitive));
    if (problems.length)
      return {
        ...back,
        bad: tr`${problems.join(tr`. `)}. Sign in to git on this machine first, or enter credentials instead.`,
      };
    connectRepos(w, plan, plain, sensitive);
  } catch (e) {
    return { ...back, bad: (e as Error).message };
  }
  dropPlan(w, kind);
  const good = tr`Connected ${plain.length + sensitive.length} ${plural(plain.length + sensitive.length, 'repository', 'repositories')} of ${PLATFORM_NAMES[kind]}, effective immediately.`;
  return { go: after(w, 'code'), good };
};
