// The only entry of the server-side tools: createToolbox is for sandbox mode, ToolStore and parseTool are for the admin
// side (D-79).
import type { AccessDesk, Authorizer, GroupKey, ToolIndex, ToolRunner } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { Calls, narrow, SYSTEM } from './call.ts';
import { commandsOf, guideText } from './catalog.ts';
import { type Answer, REPO_PATH, startEndpoint, TOOL_PATH, type ToolEndpoint } from './endpoint.ts';
import { type LoginTokens, Runs } from './run.ts';
import type { ToolStore } from './store.ts';

export { BUILTINS, type Builtin, type BuiltinField } from './builtin.ts';
export { type Caller, type Reply, SYSTEM as TOOL_SYSTEM } from './call.ts';
export { commandsOf, guideText } from './catalog.ts';
export { describeTool } from './describe.ts';
export {
  finishLogin,
  isBack,
  LoginLost,
  type LoginStart,
  renewLogin,
  revokeLogin,
  signInOf,
  startLogin,
} from './login.ts';
export { MANIFEST, parseTool, resourcesOf, type Tool } from './manifest.ts';
export { type LoginTokens, type Offered, Runs, siteOf } from './run.ts';
export { type CallRecord, type Enabled, type Level, type PastCall, type ToolChange, ToolStore } from './store.ts';

export interface ToolboxOptions {
  store: ToolStore;
  runner: ToolRunner;
  authorizer: Authorizer;
  canRead: AccessDesk['canRead'];
  /** Fetched every time, so changing a credential needs no restart. */
  key: (name: string) => string | undefined;
  /** Tokens for tools that use sign-in (D-97). */
  logins: LoginTokens;
  /**
   * The systems connected at the gateway that this group can read, one sentence each; commands in the sandbox access
   * them directly, not through here.
   */
  systems?: (group: GroupKey, bot?: string) => string[];
  /** A call found that a website needs an admin to log in or pass a captcha (D-93). */
  onLogin?: (tool: string, siteLabel: string, paused: boolean) => void;
  /** Answers `th-repo`, which comes in the same way (D-127). */
  repos: Answer;
}

export const systemText = (lines: string[]) =>
  lines.length
    ? [
        '# Connected systems',
        '',
        'These systems are connected, and the platform adds the credentials to requests.',
        '',
        ...lines.map((l) => `- ${l}`),
      ].join('\n')
    : '';

export interface Toolbox extends ToolEndpoint, ToolIndex {}

export async function createToolbox(o: ToolboxOptions): Promise<Toolbox> {
  const { store, runner, authorizer, canRead, key, logins } = o;
  const runs = new Runs(runner, key, logins);
  const calls = new Calls({ store, authorizer, runs, onLogin: o.onLogin });
  const enabled = () => store.list().flatMap(({ tool, off }) => (off ? [] : [tool]));
  const usable = (group: GroupKey, bot?: string) =>
    enabled().flatMap((t) => narrow(t, (name) => canRead(group, { system: SYSTEM, name }, bot)) ?? []);
  // Downloads while nobody is waiting; failing is fine, since it is tried again when needed and the agent is then told
  // the reason.
  for (const t of enabled())
    void runs
      .install(t)
      .catch((e: Error) => console.error(tr`Could not download the program of the tool ${t.name}: ${e.message}`));
  runs.tidy(enabled());
  const endpoint = await startEndpoint({
    [TOOL_PATH]: (who, words, files) => calls.answer(who, words, files),
    [REPO_PATH]: o.repos,
  });
  return {
    ...endpoint,
    guide(sessionKey, group, { look, bot }) {
      const make = () =>
        [systemText(o.systems?.(group, bot) ?? []), guideText(usable(group, bot), look)].filter(Boolean);
      return store.guide(sessionKey, () => make().join('\n\n')) || undefined;
    },
    commands: (group, bot) => commandsOf(usable(group, bot)),
  };
}
