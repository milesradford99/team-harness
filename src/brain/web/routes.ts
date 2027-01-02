// Which address is which page, and what each button does.

import { tr } from '../../lang/index.ts';
import { applyActs } from './applying.ts';
import { backFromGitHub, codeActs, codeInstalled, codeStep } from './code-step.ts';
import { accessActs, accessPage } from './console/access.ts';
import { addAccountActs } from './console/account-add.ts';
import { accountActs, accountLogin, accountPage, accountState, accountsPage } from './console/accounts.ts';
import { backgroundActs, backgroundLog, backgroundPage, jobPage } from './console/background.ts';
import { addActs, addGroups, botLink } from './console/bot-add.ts';
import { changeActs } from './console/bot-change.ts';
import { botModels } from './console/bot-menu.ts';
import { botFeishu, botGroups, botPage, pageActs } from './console/bot-page.ts';
import { runActs as botRunActs } from './console/bot-run.ts';
import { botState, botsPage } from './console/bots.ts';
import { botsModels, manyActs } from './console/bots-many.ts';
import { choosePage } from './console/choose.ts';
import { computerActs, computersPage } from './console/computers.ts';
import { connectionsPage } from './console/connections.ts';
import { groupList, groupPage, groupsPage } from './console/groups.ts';
import { keyActs, keysPage } from './console/keys.ts';
import { approvalsPage, changesPage } from './console/log.ts';
import { overview } from './console/overview.ts';
import { pendingActs } from './console/pending.ts';
import { grantPreview, peopleActs, peopleList, peoplePage, personPage } from './console/people.ts';
import { problemActs } from './console/problems.ts';
import { projectActs, projectZip } from './console/projects.ts';
import { promptActs, promptsPage, promptsPart } from './console/prompts.ts';
import { repoActs, repoPage, reposPage } from './console/repos.ts';
import { scheduleActs, schedulePage } from './console/schedule.ts';
import { scheduleWatch } from './console/schedule-menu.ts';
import { scheduleModels } from './console/schedule-setup.ts';
import { hallPart, schedulesPage } from './console/schedules.ts';
import { searchPage } from './console/search.ts';
import { livePart, sessionPage, sessionsPage } from './console/sessions.ts';
import { settingsPage } from './console/settings.ts';
import { siteActs, siteScreen } from './console/site-login.ts';
import { allChecks, statusPage, systemActs } from './console/system.ts';
import { taskPageActs, taskPageView } from './console/task-page.ts';
import { timezoneActs } from './console/timezone.ts';
import { backFromLogin, signingActs, signingPage } from './console/tool-login.ts';
import { toolActs, toolPage } from './console/tools.ts';
import { tourActs, tourPage, tourPart } from './console/tour.ts';
import { branchesPart, trialActs } from './console/trial.ts';
import { turnPage } from './console/turns.ts';
import { usagePage } from './console/usage.ts';
import { changing, latestPart, versionActs, versionPage } from './console/version.ts';
import { whyPage } from './console/why.ts';
import {
  type Act,
  type Part,
  type Reply,
  type Screen,
  settingsOf,
  type View,
  type Visit,
  type Web,
} from './context.ts';
import { directActs } from './direct-step.ts';
import { building } from './environment.ts';
import { feishuActs, feishuDone, feishuStep } from './feishu-step.ts';
import { groupActs } from './groups-list.ts';
import { machineFine, type StepId, stepsOf, todo } from './guide.ts';
import { harnessChecks, harnessStep, saveHarness } from './harness-step.ts';
import { languageActs, switchingPage, switchingPart } from './language.ts';
import { finished } from './layout.ts';
import { lineActs, lineStep } from './line-step.ts';
import { lineSwitchActs } from './line-switch.ts';
import { saveLocalRules, useLocal } from './local-harness.ts';
import { localActs, localPart } from './local-step.ts';
import { machineStep, recheck } from './machine-step.ts';
import { modeActs } from './mode-step.ts';
import { changeModel, modelPart } from './model-choice.ts';
import { modelStep, saveModel } from './model-step.ts';
import { refreshPlanNow } from './plan-view.ts';
import { computer, repairAct, repairing } from './repair.ts';
import { runActs } from './running.ts';
import { alive, firstAsk, settingUp, startActs, startGroups, startStep } from './start-step.ts';

const GUIDE: Record<string, View> = {
  machine: machineStep,
  model: modelStep,
  line: lineStep,
  feishu: feishuStep,
  code: codeStep,
  harness: harnessStep,
  start: startStep,
};

/** Which entry on the left a page belongs to is in console/nav.ts. */
const CONSOLE: Record<string, View> = {
  '': overview,
  bots: botsPage,
  accounts: accountsPage,
  people: peoplePage,
  groups: groupsPage,
  why: whyPage,
  connections: connectionsPage,
  repos: reposPage,
  tour: tourPage,
  sessions: sessionsPage,
  schedules: schedulesPage,
  background: backgroundPage,
  approvals: approvalsPage,
  usage: usagePage,
  changes: changesPage,
  system: settingsPage,
  version: versionPage,
  status: statusPage,
  keys: keysPage,
  prompts: promptsPage,
  computers: computersPage,
  'task-page': taskPageView,
  search: searchPage,
};
/** Detail pages such as `people/feishu:on_x`. */
const DETAIL: Record<string, View> = {
  sessions: sessionPage,
  schedules: schedulePage,
  background: jobPage,
  turns: turnPage,
  people: personPage,
  groups: groupPage,
  repos: repoPage,
  tools: toolPage,
  systems: accessPage,
  connections: (w, v) => (v.rest === 'login' ? signingPage(w, v) : choosePage(w, v)),
  bots: botPage,
  accounts: accountPage,
};

const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** Which page it goes to instead; why: why not the page they clicked. */
export interface Elsewhere {
  go: string;
  why?: string;
}

/** Where the step for setting up the model is after the installation. how is the mode or provider already chosen. */
const modelNow = (how: string | null) =>
  how === null
    ? 'bots/first'
    : how === 'direct'
      ? 'bots/first?run=direct'
      : `bots/first?run=sandbox&with=${encodeURIComponent(how)}`;

const WHY = {
  machine: tr`Solve the problems of the runtime environment first.`,
  model: tr`Complete the setup of the model before going on with later steps.`,
};

/** If an earlier step is not done, later settings cannot be saved, so it leads back to that step first. */
function guideAt(w: Web, rest: string, v: Visit) {
  const steps = stepsOf(w);
  const missing = (id: StepId) => steps.some((s) => s.id === id && s.state === 'todo');
  const before = (['machine', 'model'] as const).find(missing);
  // The network line can be set up before the model: without it the model may be out of reach. On a machine that cannot
  // use the sandbox, direct mode can be chosen instead.
  const direct = v.q.get('with') === 'direct' && machineFine(w, false);
  const early = rest === 'machine' || (['model', 'line'].includes(rest) && (before !== 'machine' || direct));
  // After the installation each item is changed on its own: Feishu has to be changeable even if the model has a
  // problem.
  if (before && !early && !finished(w)) {
    return { go: `guide/${before}`, ...(own(GUIDE, rest) ? { why: WHY[before] } : {}) };
  }
  // There is no such step after the installation: an old page left open must not start the service or create a group
  // any more.
  if (rest === 'start' && finished(w)) return { go: './' };
  // The model and running mode are changed on the page of the bot (D-116); the small local model is still here.
  const how = v.q.get('with');
  if (rest === 'model' && finished(w) && settingsOf(w) && how !== 'local') return { go: modelNow(how) };
  return own(GUIDE, rest)?.(w, v);
}

export async function find(w: Web, path: string, v: Visit): Promise<Screen | Elsewhere | undefined> {
  const [first = '', ...others] = path.split('/');
  const rest = others.join('/');
  if (path === 'language') return switchingPage(w, v);
  if (first === 'guide') return guideAt(w, rest, v);
  // With nothing but warnings the first step passes too; before anything is set up it stops there first, so people
  // repair it or choose to go on without.
  if (!settingsOf(w) && computer(w).some((c) => c.level === 'warn')) return { go: 'guide/machine' };
  if (!finished(w)) return { go: `guide/${todo(w) ?? 'start'}` };
  return rest ? own(DETAIL, first)?.(w, { ...v, rest: decodeURIComponent(rest) }) : own(CONSOLE, first)?.(w, v);
}

export const PARTS: Record<string, Part> = {
  'feishu-link': feishuDone,
  'code-installed': codeInstalled,
  'harness-checks': harnessChecks,
  'start-groups': startGroups,
  alive,
  'setting-up': settingUp,
  local: localPart,
  first: firstAsk,
  tour: tourPart,
  groups: groupList,
  'schedule-hall': hallPart,
  'schedule-models': scheduleModels,
  'schedule-watch': scheduleWatch,
  checks: allChecks,
  record: livePart,
  'background-log': backgroundLog,
  latest: latestPart,
  branches: branchesPart,
  changing,
  switching: switchingPart,
  repairing,
  building,
  models: modelPart,
  prompts: promptsPart,
  'bot-link': botLink,
  'bot-feishu': botFeishu,
  'bot-groups': botGroups,
  'bot-models': botModels,
  'bots-models': botsModels,
  'bot-add-groups': addGroups,
  'bot-state': botState,
  'people-list': peopleList,
  'grant-preview': grantPreview,
  'account-login': accountLogin,
  'account-state': accountState,
  'site-screen': siteScreen,
};

export const ACTS: Record<string, Act> = {
  recheck,
  ...tourActs,
  repair: repairAct,
  'model-save': saveModel,
  ...localActs,
  'harness-save': saveHarness,
  'harness-local': useLocal,
  'harness-rules': saveLocalRules,
  ...directActs,
  'model-change': changeModel,
  ...modeActs,
  ...lineActs,
  ...lineSwitchActs,
  ...feishuActs,
  ...codeActs,
  ...groupActs,
  ...pendingActs,
  ...scheduleActs,
  ...backgroundActs,
  ...addActs,
  ...pageActs,
  ...botRunActs,
  ...changeActs,
  ...manyActs,
  ...accountActs,
  ...addAccountActs,
  'plan-refresh': refreshPlanNow,
  ...startActs,
  ...runActs,
  ...applyActs,
  ...languageActs,
  ...peopleActs,
  ...repoActs,
  ...computerActs,
  ...taskPageActs,
  ...projectActs,
  ...toolActs,
  ...signingActs,
  ...siteActs,
  ...accessActs,
  ...systemActs,
  ...problemActs,
  ...timezoneActs,
  ...keyActs,
  ...promptActs,
  ...versionActs,
  ...trialActs,
};

/**
 * Coming back from another website: the address for sign-ins is fixed (it was given when registering), everything else
 * is GitHub. undefined if it does not match the one that was started.
 */
export const BACK = (w: Web, path: string, q: URLSearchParams): Promise<Reply | undefined> =>
  path === 'login' ? backFromLogin(w, q) : backFromGitHub(w, path, q);

/** Files to download: the content and the file name. */
export const FILES: Record<string, (w: Web, v: Visit) => Promise<{ name: string; body: Buffer } | undefined>> = {
  project: projectZip,
};
