// Opens a browser on this machine. That is impossible over a remote login or without a desktop, in which case the
// caller prints the link instead.
import { spawn } from 'node:child_process';

function opener(env: NodeJS.ProcessEnv): string | undefined {
  // Over ssh the browser would open on the screen of the remote machine.
  if (env.SSH_CONNECTION || env.SSH_TTY) return undefined;
  return env.DISPLAY || env.WAYLAND_DISPLAY ? 'xdg-open' : undefined;
}

/** Returns whether it was opened. url shows up in the process list, so it must only work once (server.ts). */
export function openBrowser(url: string, env = process.env): Promise<boolean> {
  const command = env.BROWSER || opener(env);
  if (!command) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn(command, [url], { stdio: 'ignore', detached: true });
    child.once('error', () => resolve(false));
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
}
