// The Harness repository on this machine (D-87): for teams without a code platform. Created with one click in the
// wizard, the rules are changed right on the web page, and it can be moved to a code platform later.
import { userInfo } from 'node:os';
import {
  HARNESS,
  type HarnessOptions,
  LOCAL,
  LOCAL_HARNESS,
  Projects,
  readRules,
  saveRules,
  useLocalHarness,
} from '../../config/index.ts';
import type { Identity } from '../../contracts/index.ts';
import { tr } from '../../lang/index.ts';
import { harnessToken } from '../state.ts';
import { type Act, change, grantsOf, settingsOf, type Visit, type Web } from './context.ts';
import { after } from './guide.ts';
import { type Html, html, trHtml } from './html.ts';
import { area, aside, button, form, head, later, next, sheet } from './ui.ts';

export const isLocal = (url: string | undefined) => url === LOCAL_HARNESS;

export function operator(): Identity {
  const { username } = userInfo();
  return { channel: 'cli', id: username, name: username };
}

/** The remote repository in use now; undefined if none is set up or it is already on this machine. */
function remoteNow(w: Web): HarnessOptions | undefined {
  const url = settingsOf(w)?.harness;
  if (!url || isLocal(url)) return undefined;
  return { dataDir: w.state.dataDir, url, token: harnessToken(w.state, url) };
}

/** The screen after choosing "This machine". */
export function localPage(w: Web, inside: Html): Html {
  const { root } = new Projects(w.state.dataDir);
  return sheet(
    form(
      'harness-local',
      tr`Creating`,
      html`<h2>${tr`Keep it on this machine`}</h2><p>${tr`It needs no account on a code platform and nothing is uploaded. You change the team rules on this page; when an agent wants to change them, an admin has to approve it.`}</p>
<p>${trHtml`The contents are in <code>${root}</code>; back up this directory regularly. You can move it to a code platform on this page later, together with the rules, skills, notes and history.`}</p>
${remoteNow(w) && html`<p>${tr`The rules, skills and notes in the current repository are copied to this machine; the original repository stays as it is.`}</p>`}
<div class="end">${button(tr`Create and continue`)}</div>`,
    ),
    inside,
  );
}

export async function localDone(w: Web, { keep }: Visit, inside: Html): Promise<Html> {
  const { dataDir } = w.state;
  const { text, at } = await readRules(dataDir);
  return html`${head(tr`The Harness repository is set up`, tr`It is kept on this machine`)}
${sheet(later('harness-checks', tr`Checking the Harness repository`))}
${sheet(
  form(
    'harness-rules',
    tr`Saving`,
    html`<h2>${tr`Write the team rules`}</h2><p>${tr`Applies to all new threads once saved. It already contains general working agreements; add what agents cannot find out by themselves, such as what each project is for and the terms of your business.`}</p><input type="hidden" name="at" value="${keep.at ?? at}">${area('rules', 'AGENTS.md', { value: keep.rules ?? text })}<div class="end">${button(tr`Save`, 'quiet')}</div>`,
  ),
  inside,
)}
${next(after(w, 'harness'), tr`Next`)}${aside(html`<a href="file/project?name=${HARNESS}" download>${tr`Download the rules and skills`}</a>`, html`<a href="guide/harness?change=1">${tr`Move it to a code platform`}</a>`)}`;
}

/** Creates it on this machine, or goes on using the one already there. */
export async function makeLocal(w: Web): Promise<'new' | 'kept' | 'copied'> {
  const { dataDir } = w.state;
  const how = await useLocalHarness(dataDir, operator(), remoteNow(w));
  // All agents can read it, and pushing needs the approval of an admin: it has no owner and does not count as a
  // business repository, so people who can always write to all business repositories cannot change the team rules.
  grantsOf(w).setLevel({ system: LOCAL, name: HARNESS }, 'open');
  change(w, { harness: LOCAL_HARNESS });
  return how;
}

export const useLocal: Act = async (w) => {
  const good = {
    new: tr`The Harness repository was created with the team rules, an explanation and the plugin list.`,
    kept: tr`The Harness repository already on this machine is used; its contents were not changed.`,
    copied: tr`The rules, skills and notes were copied to this machine.`,
  }[await makeLocal(w)];
  return { go: 'guide/harness', good };
};

export const saveLocalRules: Act = async (w, f) => {
  const { dataDir } = w.state;
  if (!isLocal(settingsOf(w)?.harness))
    return { bad: tr`The Harness repository is not on this machine. Change it on the code platform.` };
  const text = `${f.get('rules').replaceAll('\r\n', '\n')}\n`;
  const saved = await saveRules(dataDir, { text, at: f.get('at') }, operator());
  if (saved) return { go: 'guide/harness', good: tr`The team rules are saved and apply to new threads.` };
  const { at } = await readRules(dataDir);
  return {
    go: 'guide/harness',
    bad: tr`Someone else changed the rules in the meantime, so nothing was saved yet. Compare them with the downloaded repository; clicking "Save" again uses what is on this page.`,
    keep: { rules: f.get('rules'), at },
  };
};

/**
 * When changing to an empty remote repository, moves all contents and history of the one on this machine there. Returns
 * false if the one in use is not on this machine.
 */
export async function moveOut(w: Web, url: string, token: string | undefined): Promise<boolean> {
  if (!isLocal(settingsOf(w)?.harness)) return false;
  const header = token && ['Authorization', `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`];
  await new Projects(w.state.dataDir).move(HARNESS, {
    repo: new URL(url).pathname.replace(/^\/|\.git$/g, ''),
    url,
    ...(header ? { header: header as [string, string] } : {}),
  });
  return true;
}
