// The two modes may only differ where it is registered (D-86): direct mode = everything in sandbox mode + what
// this machine offers - restrictions.
// What the team gives agents (repositories, environment, connected systems, tools, guidance) does not look at the
// mode. Only the reasons below justify looking.
// If a new feature asks for the mode in a file that is not registered, this fails: first consider whether it gives
// something to only one of the modes.
import { read, walk } from './lib.ts';

const WHY: Record<string, string[]> = {
  'Restrictions: the sandbox, approvals and enabling groups only exist in sandbox mode': [
    'src/brain/access-commands.ts',
    'src/brain/cli.ts',
    'src/brain/doctor.ts',
    'src/brain/web/console/bot-add.ts',
    'src/brain/web/console/bot-page.ts',
    'src/brain/web/console/frame.ts',
    'src/brain/web/console/groups.ts',
    'src/brain/web/console/overview.ts',
    'src/brain/web/console/people.ts',
    'src/brain/web/console/scope.ts',
    'src/brain/web/console/system.ts',
    'src/brain/web/feishu-step.ts',
    'src/brain/web/groups-list.ts',
    'src/brain/web/guide.ts',
    'src/brain/web/machine-step.ts',
    'src/brain/web/repair.ts',
  ],
  'This machine: which agent and model to use, the logins and network of this machine': [
    'src/brain/account-pick.ts',
    'src/brain/line.ts',
    'src/brain/model-check.ts',
    'src/brain/models.ts',
    'src/brain/own-login.ts',
    'src/brain/plan.ts',
    'src/brain/repairs.ts',
    'src/brain/service.ts',
    'src/brain/web/accounts.ts',
    'src/brain/web/bot-edit.ts',
    'src/brain/web/code-step.ts',
    'src/brain/web/console/account-tools.ts',
    'src/brain/web/console/accounts.ts',
    'src/brain/web/console/bot-menu.ts',
    'src/brain/web/console/bots-many.ts',
    'src/brain/web/console/bots-plan.ts',
    'src/brain/web/console/bots.ts',
    'src/brain/web/console/schedule-setup.ts',
    'src/brain/web/console/spares.ts',
    'src/brain/web/console/why.ts',
    'src/brain/web/line-check.ts',
    'src/brain/web/line-step.ts',
    'src/brain/web/model-choice.ts',
    'src/brain/web/own-repos.ts',
    'src/brain/web/plan-view.ts',
    'src/brain/web/spares.ts',
    'src/executor/antigravity.ts',
    'src/executor/claude-code.ts',
    'src/executor/pi.ts',
  ],
  'Assembly and switching: which mode is chosen, and where the two parts above are connected': [
    'src/brain/computers.ts',
    'src/brain/direct-line.ts',
    'src/brain/direct.ts',
    'src/brain/init.ts',
    'src/brain/main.ts',
    'src/brain/prompts/rehearse.ts',
    'src/brain/seats.ts',
    'src/brain/web/console/bot-run.ts',
    'src/config/accounts.ts',
    'src/config/bots.ts',
    'src/brain/web/context.ts',
    'src/brain/web/direct-step.ts',
    'src/brain/web/mode-step.ts',
    'src/brain/web/model-step.ts',
    'src/executor/executor.ts',
    'src/executor/runner-link.ts',
  ],
  'Not in sandbox mode yet: the first version of background tasks only works in direct mode; D-102 says what sandbox mode needs':
    ['src/brain/background.ts'],
};

/** The ways of writing "which mode is this". */
const ASKS =
  /\b(?:isDirect|isDirectBot|hasDirect|hasSandboxed|anyDirect|anySandboxed|directOf|directRunOf)\b|\.direct\b|'(?:sandbox|direct)' in /;

export function checkModes(fail: (msg: string) => void) {
  const listed = new Set(Object.values(WHY).flat());
  for (const f of walk(['.git', 'node_modules']).filter((p) => /^src\/.+\.ts$/.test(p) && !p.endsWith('.test.ts'))) {
    // Comments and plain re-exports do not count.
    const code = read(f).replace(/^\s*(?:\/\/|\/?\*).*$|^export \{[^}]*\}/gm, '');
    const asks = ASKS.test(code);
    if (asks && !listed.has(f)) {
      fail(
        `${f}: this looks at the mode. What the team gives agents has to exist in both modes and is connected in src/brain/team.ts. Register it in scripts/governance/modes.ts only if it really is a restriction or a matter of this machine`,
      );
    }
    if (!asks && listed.has(f)) fail(`${f}: no longer looks at the mode; remove it from scripts/governance/modes.ts`);
    if (/sandbox-runtime\/dist\//.test(code) && f !== SWAPPER) {
      fail(
        `${f}: interfaces srt does not publish may only be used in ${SWAPPER}, so that an upgrade knows where to look`,
      );
    }
    listed.delete(f);
  }
  for (const f of listed) fail(`scripts/governance/modes.ts registers ${f}, which does not exist`);
  const { dependencies } = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
  if (!/^\d/.test(dependencies['@anthropic-ai/sandbox-runtime'] ?? '')) {
    fail(
      `package.json: @anthropic-ai/sandbox-runtime needs an exact version, because ${SWAPPER} uses interfaces it does not publish`,
    );
  }
}

const SWAPPER = 'src/executor/swapper.ts';
