// Launcher of OpenCLI: it and its dependencies are npm packages downloaded separately; this links them into a
// node_modules in this call's own home directory and runs it.
// Commands that need a browser connect to the tab given by the platform (D-93); afterwards this looks at the result and
// tells the platform with fixed exit codes that a login is needed.
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tr } from '../../lang/index.ts';
import { having } from './exec.ts';

const { HOME = '', BROWSER_HOST, BROWSER_PORT, BROWSER_TAB, OPENCLI_CODE } = process.env;
const [out, err] = [join(HOME, 'out'), join(HOME, 'err')];
const NEEDS_LOGIN = 77;
const BLOCKED = 78;
const EMPTY = 66;

function start(args: string[]) {
  const home = join(HOME, 'opencli');
  for (const dir of having('package.json')) {
    const { name } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string };
    const at = join(home, 'node_modules', name);
    if (existsSync(at)) continue;
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(dir, at);
  }
  const main = join(home, 'node_modules/@jackwener/opencli/dist/src/main.js');
  // Look for dependencies where the link is, not where the package was unpacked.
  const node = ['node', '--preserve-symlinks', '--preserve-symlinks-main', main, ...args];
  if (!BROWSER_TAB) return process.execve?.(process.execPath, node, process.env);
  const env = {
    ...process.env,
    OPENCLI_CDP_ENDPOINT: `ws://${BROWSER_HOST}:${BROWSER_PORT}/tab/${BROWSER_TAB}`,
    // Publishing uploads files, for which 60 seconds are often too short; everything else keeps its own 60 seconds.
    ...(/^publish/.test(args[1] ?? '') ? { OPENCLI_BROWSER_COMMAND_TIMEOUT: '280' } : {}),
  };
  const [self, site] = [fileURLToPath(import.meta.url), args[0] ?? ''];
  const script =
    'self=$1; site=$2; shift 2; "$@" >"$HOME/out" 2>"$HOME/err"; OPENCLI_CODE=$? exec node "$self" "$site"';
  const shell = ['sh', '-c', script, 'sh', self, site, process.execPath, ...node.slice(1)];
  process.execve?.('/bin/sh', shell, { ...env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` });
}

/**
 * Messages with an exit code other than 77 that really mean someone has to log in, from the source of 2.2.0 and from
 * tests.
 */
const LOGIN = /AUTH_REQUIRED|LOGIN_WALL/;
/** A captcha is wanted, or the website finds the requests too frequent. */
const RISK =
  /SECURITY_BLOCK|RATE_LIMITED|blocked this search request|verify login\/security state|HTTP (?:412|429|461|471)\b/;

/**
 * Without a login some commands fail, while others return an empty result and report success (seen with Zhihu's
 * trending list); both must be made clear.
 */
function finish(site: string, code: number) {
  const [result, said] = [readFileSync(out, 'utf8'), readFileSync(err, 'utf8')];
  process.stdout.write(result);
  process.stderr.write(said);
  const login = code === NEEDS_LOGIN || (code !== 0 && LOGIN.test(said + result));
  if (login || (code !== 0 && RISK.test(said + result))) {
    console.error(
      tr`${site} needs a login or verification. Ask an admin to open this tool under "External tools" in the admin console and deal with it in "Website logins".`,
    );
    process.exitCode = login ? NEEDS_LOGIN : BLOCKED;
  } else if (code === 0 && /^\s*(?:\[\]|\{[^[\]{}]*"data":\s*\[\][^[\]]*\})\s*$/.test(result)) {
    console.error(tr`${site} returned nothing: there may really be nothing, or nobody is signed in yet.`);
    process.exitCode = EMPTY;
  } else process.exitCode = code;
}

if (OPENCLI_CODE === undefined) start(process.argv.slice(2));
else finish(process.argv[2] ?? '', Number(OPENCLI_CODE));
