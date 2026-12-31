// The runner for tool processes (D-79, INV-17): one per call, holding the srt of that call outside the sandbox and only
// letting through declared addresses. Separate from the agent's runner (runner.ts): it does not go through the gateway
// or decrypt HTTPS, and protocols other than HTTP work too.
import { spawn } from 'node:child_process';
import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { tr } from '../lang/index.ts';
import { credentialMaskingIn } from './ipc.ts';
import { killChildren, killTurn } from './process-tree.ts';

export interface ToolInit {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  /** `host:port` that can be connected to; the host can be `*.domain`. */
  hosts: string[];
  /** Local port in the sandbox → the address to connect to. Only on Linux. */
  forwards: { port: number; to: string }[];
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
}

if (!process.send) {
  console.error(tr`Tool processes can only be started by the Team Harness service.`);
  process.exit(2);
}

let child: ReturnType<typeof spawn> | undefined;
const stop = () => {
  if (child?.pid) killTurn(child.pid, true);
};
// If the service exits or is killed, the tool process goes too (INV-09).
process.on('disconnect', () => {
  stop();
  process.exit(1);
});
process.on('exit', killChildren);
process.on('SIGTERM', () => (child ? stop() : process.exit(143)));
process.on('SIGINT', () => {});

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Programs that do not speak HTTP ignore the proxy, so local ports are opened in the sandbox and forwarded to the
 * declared addresses through srt's proxy; the program starts once all ports are open. Forwarding is a convenience, not
 * a boundary: asking the proxy directly does not reach undeclared addresses either.
 */
function forwarding(forwards: ToolInit['forwards'], argv: string[]): string {
  const command = argv.map(quote).join(' ');
  const hex = (port: number) => port.toString(16).toUpperCase().padStart(4, '0');
  // srt exempts all private networks from the proxy, but the sandbox has no other way out, so HTTP programs that
  // declared a private address could not connect. Only keep the exemption for this machine, for the forwarded ports.
  // srt also sets TMPDIR to a directory that does not exist in the sandbox; the home directory is this call's own
  // temporary directory.
  const direct = `export TMPDIR="$HOME" NO_PROXY=${forwards.length ? 'localhost,127.0.0.1' : ''}; export no_proxy="$NO_PROXY"`;
  if (!forwards.length) return `sh -c ${quote(`${direct}; exec "$@"`)} sh ${command}`;
  const script = [
    direct,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: these are shell variables
    'at=${HTTP_PROXY#http://}; at=${at%/}; auth=; case $at in *@*) auth=${at%@*}; at=${at##*@} ;; esac',
    ...forwards.map(
      ({ port, to }) =>
        `socat TCP-LISTEN:${port},fork,reuseaddr,bind=127.0.0.1 "PROXY:\${at%:*}:${to},proxyport=\${at##*:}\${auth:+,proxyauth=$auth}" </dev/null >/dev/null 2>&1 &`,
    ),
    `n=0; until ${forwards.map(({ port }) => `grep -q ":${hex(port)} .* 0A " /proc/net/tcp`).join(' && ')}; do n=$((n+1)); [ $n -gt 200 ] && { echo ${quote(tr`Port forwarding did not start`)} >&2; exit 1; }; sleep 0.02; done`,
    'exec "$@"',
  ];
  return `sh -c ${quote(script.join('\n'))} sh ${command}`;
}

async function start(init: ToolInit) {
  // The machine's proxy settings must not silently open a way out for tools (runner.ts does the same).
  for (const k of Object.keys(process.env)) if (/proxy$/i.test(k)) delete process.env[k];
  const declared = (at: string) =>
    init.hosts.some((h) => (h.startsWith('*') ? at.endsWith(h.slice(1)) && !at.startsWith('.') : h === at));
  const config = {
    network: {
      allowedDomains: init.hosts,
      deniedDomains: [],
      // Connect to declared addresses as they are: the program does TLS itself, which is needed for mutual
      // certificates.
      refuseOpaqueTunnels: false,
    },
    filesystem: init.filesystem,
  };
  const masking = credentialMaskingIn(config);
  if (masking) throw new Error(masking);
  await SandboxManager.initialize(config, async ({ host, port }) => declared(`${host}:${port}`));
  const command = await SandboxManager.wrapWithSandbox(forwarding(init.forwards, init.argv));
  const env = { ...init.env };
  child = spawn(command, { cwd: init.cwd, shell: true, detached: true, env, stdio: 'inherit' });
  child.on('error', (e) => {
    console.error(tr`Cannot start the tool: ${e.message}`);
    process.exit(3);
  });
  child.on('exit', async (code, signal) => {
    await SandboxManager.reset().catch(() => {});
    process.exit(code ?? (signal ? 128 : 1));
  });
}

process.once('message', (init: ToolInit) => {
  start(init).catch((e: Error) => {
    process.send?.({ failed: e.message });
    process.exit(3);
  });
});
