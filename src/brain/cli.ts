#!/usr/bin/env -S node --disable-warning=ExperimentalWarning --disable-warning=CLAUDE_SDK_CAN_USE_TOOL_SHADOWED
// The entry point of the team-harness command: looks at the first word and hands over to the right file.
// Has to stay the first import: it decides the language the others are loaded in.
import './language.ts';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  anySandboxed,
  followParent,
  handOver,
  LOG_COMMAND,
  proxyEnv,
  readSettings,
  removeService,
  serviceStatus,
  useLocalBin,
  Versions,
} from '../config/index.ts';
import { reportWithoutNetwork } from '../executor/index.ts';
import { tr } from '../lang/index.ts';
import { accessCommand } from './access-commands.ts';
import { clearBackground } from './background.ts';
import { backup, restore } from './backup.ts';
import { checkSetup, show } from './doctor.ts';
import { helpFor } from './help.ts';
import { prepare } from './init.ts';
import { listKeys, setKey } from './keys.ts';
import { markLevels } from './log.ts';
import { runBrain } from './main.ts';
import { talkToOutside } from './outside.ts';
import { runOwn } from './own-login.ts';
import { checkComputer, checkPrograms, fixAll, repairsIn } from './repairs.ts';
import { startService } from './service.ts';
import { DEFAULT_DATA_DIR, openState, SetupError, type State } from './state.ts';
import { takeOver } from './takeover.ts';
import { toolCommand } from './tool-commands.ts';
import { rollbackCommand, updateCommand } from './update-commands.ts';
import { usageReport } from './usage.ts';
import { runWeb } from './web/run.ts';
import { useZone } from './zone.ts';

reportWithoutNetwork();

/** Arguments after `claude` go to Claude Code as they are (D-78) and are not parsed here. */
const words = process.argv.slice(2);
const BEFORE = ['--data-dir', '--account'];
const at = words.findIndex(
  (w, i) => w === 'claude' && i % 2 === 0 && words.slice(0, i).every((x, j) => j % 2 || BEFORE.includes(x)),
);
const forClaude = at < 0 ? undefined : words.splice(at).slice(1);

const { values, positionals } = (() => {
  try {
    return parseArgs({
      args: words,
      allowPositionals: true,
      options: {
        'data-dir': { type: 'string', default: DEFAULT_DATA_DIR },
        direct: { type: 'boolean' },
        account: { type: 'string' },
        agent: { type: 'string' },
        dir: { type: 'string' },
        yes: { type: 'boolean' },
        remove: { type: 'string' },
        days: { type: 'string' },
        print: { type: 'boolean' },
        superuser: { type: 'boolean' },
        off: { type: 'string' },
        on: { type: 'string' },
        export: { type: 'string' },
        host: { type: 'string' },
        repos: { type: 'string' },
        sensitive: { type: 'string' },
        key: { type: 'string' },
        'read-key': { type: 'string' },
        'app-id': { type: 'string' },
        'git-user': { type: 'string' },
        owner: { type: 'string' },
        expires: { type: 'string' },
        prices: { type: 'string' },
        port: { type: 'string' },
        fix: { type: 'boolean' },
        for: { type: 'string' },
        name: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        /** The current user in the terminal channel, for trying out and tests. */
        as: { type: 'string', default: userInfo().username },
      },
    });
  } catch (e) {
    console.error(tr`Error: ${(e as Error).message}\nRun team-harness --help for usage.`);
    process.exit(2);
  }
})();
const dataDir = resolve(values['data-dir']);
try {
  useZone(readSettings(dataDir)?.timezone);
} catch {
  // The command itself reports settings that cannot be read.
}
/**
 * An installed version includes the commit, such as 0.1.0-1e59b2e; when run from source there is only the version
 * number.
 */
const VERSION: string = Versions.running ?? createRequire(import.meta.url)('../../package.json').version;

async function doctor(): Promise<number> {
  let settings: ReturnType<typeof readSettings>;
  let broken = false;
  try {
    settings = readSettings(dataDir);
  } catch {
    // The configuration cannot be parsed; that is reported below.
    broken = true;
  }
  const machine = () => checkComputer(dataDir, !settings || anySandboxed(settings));
  const look = async () => [...machine(), ...(await checkPrograms(settings))];
  if (values.fix) {
    const say = (step: string, waiting?: string) =>
      console.log(
        waiting
          ? tr`This needs administrator rights. Enter the system password of the current account: ${waiting}.`
          : tr`Repairing: ${step}`,
      );
    await fixAll({ look, say, dialog: false }).catch((e: Error) =>
      console.error(tr`Not everything could be repaired: ${e.message}`),
    );
  }
  const computer = machine();
  const bad = show(tr`Runtime environment`, computer);
  const left = repairsIn(computer);
  if (left.length && !values.fix) {
    console.log(
      tr`Can be repaired automatically: ${left.map((r) => r.what).join(tr`; `)}. Run team-harness doctor --fix\n`,
    );
  }
  if (bad) return 1;
  // The install script runs it before anything is configured; then only the machine is checked.
  if (values.fix && !settings && !broken) return 0;
  return show(tr`Configuration`, await checkSetup(openState(dataDir), true)) ? 1 : 0;
}

async function service(action: string | undefined): Promise<string> {
  if (!action)
    return serviceStatus() ?? tr`The system service is not installed. To install it: team-harness service install`;
  if (action === 'remove') {
    const said = removeService() ? tr`The service was stopped and removed. ` : tr`The system service is not installed.`;
    return `${said}${await clearBackground(dataDir)}`;
  }
  if (action !== 'install') throw new Error(tr`Invalid action. Only service install and service remove are supported.`);
  const notes = startService(dataDir);
  return [
    tr`The service is running and starts automatically with the machine.\nTo view the log: ${LOG_COMMAND}`,
    ...notes.map((n) => tr`Note: ${n}`),
  ].join('\n');
}

async function key(state: State, action?: string, name?: string): Promise<string | undefined> {
  const { owner, expires } = values;
  if (!action) return listKeys(state.secrets, state.db);
  if (action === 'set' && name) {
    return setKey(state.secrets, { name, ...(owner ? { owner } : {}), ...(expires ? { expires } : {}) });
  }
  if (action === 'remove' && name)
    return state.secrets.remove(name)
      ? tr`Deleted the credential ${name}.`
      : tr`The credential ${name} does not exist.`;
  return undefined;
}

/** Returns what to print; undefined means the command is not recognized. */
async function command(words: string[]): Promise<string | undefined> {
  if (words[0] === 'service') return service(words[1]);
  if (words[0] === 'restore') return words[1] ? restore(dataDir, words[1]) : undefined;
  const state = openState(dataDir);
  if (words[0] === 'outside') return talkToOutside(state).then(() => '');
  if (words[0] === 'tool') return toolCommand(state, words.slice(1), values);
  if (words[0] === 'key') return key(state, words[1], words[2]);
  if (words[0] === 'takeover') return takeOver(state, words[1]);
  if (words[0] === 'update') return updateCommand(state);
  if (words[0] === 'rollback') return rollbackCommand(state, words[1]);
  if (words[0] === 'backup') return words[1] ? backup(state, words[1]) : undefined;
  if (words[0] === 'usage') return usageReport(state, values.prices);
  return accessCommand(state, words, values);
}

async function run(): Promise<number> {
  const [first = 'web'] = positionals;
  if (values.help) {
    console.log(helpFor(positionals[0]));
    return 0;
  }
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  if (first === 'doctor') return doctor();
  if (forClaude) return runOwn(openState(dataDir), forClaude, values.account);
  if (first === 'init' || first === 'web') {
    await runWeb(dataDir, { port: Number(values.port ?? 0), fresh: prepare(dataDir, values) });
    return 0;
  }
  if (first === 'start') {
    markLevels();
    await runBrain({ state: openState(dataDir), user: values.as });
    return 0;
  }
  const said = await command(positionals);
  if (said === undefined) {
    console.error(tr`Error: unknown command ${positionals.join(' ')}\n\n${helpFor(first)}`);
    return 2;
  }
  console.log(said);
  return 0;
}

followParent();
useLocalBin();
// A proxy is set in the terminal, but Node does not use it by default. The switch is only read at startup, so it starts
// again with it.
const proxied = forClaude || values.help || values.version ? undefined : proxyEnv();
if (proxied) process.exit(await handOver([...process.execArgv, ...process.argv.slice(1)], proxied));

try {
  process.exitCode = await run();
} catch (e) {
  console.error(tr`Error: ${(e as Error).message}`);
  // If the service fails halfway through starting, open listeners would keep the process from exiting.
  process.exit(e instanceof SetupError ? 2 : 1);
}
