// The connector on the computer (D-85). Run by the start script: `pair <address> <fingerprint>` pairs first, without
// arguments it uses the earlier pairing.
// The window is the connection: open means connected, closed means disconnected. Nothing stays in the background and
// nothing starts with the computer.

import { language, tr } from '../../lang/index.ts';
import { Connection } from './connection.ts';
import { readPairing, START } from './home.ts';
import { pair } from './pair.ts';
import { installClaude, installDriver } from './tools.ts';

/** The start script starts it again when it sees this exit code: the program has a new version. */
const AGAIN = 75;

/** The command for pairing works only once; this is for connecting again. Linux has no icon on the desktop. */
const REOPEN =
  {
    win32: tr`To connect again: double-click "Team Harness" on the desktop; it need not be paired again.`,
    darwin: tr`To connect again: run ${START} in the same terminal app or double-click "Team Harness" on the desktop; it need not be paired again.`,
  }[process.platform as string] ?? tr`To connect again: run ${START} in a terminal; it need not be paired again.`;

/**
 * macOS grants the permissions to the app running this window, which is not always the Terminal that comes with the
 * system.
 */
function terminal(): string {
  const { TERM_PROGRAM: app = '' } = process.env;
  if (app === 'Apple_Terminal') return tr`the Terminal app`;
  return /^[\w. -]{1,40}$/.test(app)
    ? tr`the terminal app you are using (${app.replace(/\.app$/, '')})`
    : tr`the terminal app you are using`;
}

const say = (text: string) => console.log(`${new Date().toLocaleTimeString(language, { hour12: false })}  ${text}`);

async function driver() {
  try {
    return await installDriver();
  } catch (e) {
    say(
      tr`${(e as Error).message}. The agent cannot control the screen for now, but it can still run commands and read and write files.`,
    );
    return undefined;
  }
}

async function main(): Promise<number> {
  const [todo, url, pin] = process.argv.slice(2);
  const pairing = todo === 'pair' && url && pin ? await pair(url, pin) : readPairing();
  if (!pairing) {
    if (todo !== 'pair')
      console.log(tr`This computer is not paired yet. Send the bot "connect my computer" in a private chat in Feishu.`);
    return 1;
  }
  const claude = await installClaude();
  const ui = await driver();
  if (process.platform === 'darwin' && ui)
    console.log(
      tr`For the agent to control the screen, turn on "Accessibility" and "Screen Recording" for ${terminal()} under "System Settings > Privacy & Security", quit it, open it again and reconnect. Ignore this if they are already on.\n`,
    );
  console.log(tr`Closing this window disconnects it. ${REOPEN}\n`);
  say(tr`Connecting; only ${pairing.owner} can use this computer`);
  const connection = new Connection({ pairing, claude, driver: ui, say });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const)
    process.on(s, () => {
      connection.bye();
      setTimeout(() => process.exit(0), 300);
    });
  const how = await connection.run();
  if (how === 'updated') return AGAIN;
  say(
    how === 'left'
      ? tr`You disconnected this computer in Feishu. ${REOPEN}`
      : tr`The service no longer accepts this computer. Pair it again in Feishu.`,
  );
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e: Error) => {
    console.log(tr`Cannot go on: ${e.message}`);
    process.exit(1);
  },
);
