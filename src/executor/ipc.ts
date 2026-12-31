// Messages between the service and the runner (Node's IPC channel, the runner's fd 3). This is an internal protocol of
// the executor and not public to other modules.
//
// Trust boundary: the channel exists only between the service and the runner. Processes in the sandbox cannot get at it
// (the fd is not inherited and NODE_CHANNEL_FD is not in the environment), nor can a message claim who it is from. The
// service binds the channel to its turn when it starts the runner (INV-07).
import type { EgressVerdict } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { SnapshotView } from './snapshot-view.ts';
import type { TeamCommands } from './team-commands.ts';

/**
 * The sandbox configuration passed to srt (the part that can be written as JSON; the runner attaches filterRequest
 * itself).
 */
export interface SandboxSpec {
  network: {
    allowedDomains: string[];
    /**
     * Do not connect if a domain in the rules resolves to one of these addresses (in addition to srt's built-in sets,
     * D-48).
     */
    deniedResolvedAddresses: string[];
    deniedDomains: string[];
    refuseOpaqueTunnels: boolean;
    requireHostMatch: boolean;
    tlsTerminate: Record<string, never>;
    /**
     * Allows adding headers to plain requests, only for the one-time token sent to the local model relay
     * (session-dir.ts).
     */
    allowPlaintextHeaderSet: boolean;
  };
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[]; denyWrite: string[] };
}

export type BrainToRunner =
  | {
      t: 'init';
      /** Missing means direct mode: started directly, without a sandbox (D-63). */
      sandbox?: SandboxSpec;
      /** The system seen in the sandbox; the machine's own if missing (D-75). */
      system?: SnapshotView;
      /** The team commands brought over in direct mode (D-86). */
      team?: TeamCommands;
      argv: string[];
      /** The agent's working directory; the runner itself stands in an empty one (session-dir.ts). */
      cwd: string;
    }
  | { t: 'verdict'; id: number; verdict: EgressVerdict };

export type RunnerToBrain =
  /**
   * The sandbox's process tree has started. pgid is for cleanup; ipc is the /proc link of the runner's end of the
   * channel (like socket:[123]), used to verify that it did not leak into the sandbox.
   */
  | { t: 'started'; pgid: number; ipc: string }
  | { t: 'egress'; id: number; method: string; url: string; headers: Record<string, string> };

/**
 * Whether the sandbox may connect to a host that is not in the configuration: only public domains on ports 80 and 443
 * (D-60). IP addresses are not allowed, because srt does not check literal addresses. srt blocks domains that resolve
 * to private networks, this machine or cloud metadata (address-guard.ts), and the gateway is still asked about every
 * request.
 */
export const mayConnect = (host: string, port: number | undefined) =>
  (port === 80 || port === 443) && /^(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*$/i.test(host);

/**
 * INV-01: srt's credential masking (`credentials`, mode `mask`) replaces placeholders with real values in request
 * bodies too, which leaked them in tests (gateway.md), so the sandbox configuration must not contain it. Only network
 * and filesystem are accepted; credentials or mask at any level refuses the start. Returns a description of the
 * problem, or undefined if there is none.
 */
export function credentialMaskingIn(spec: unknown): string | undefined {
  if (!spec || typeof spec !== 'object') return tr`the sandbox configuration has to be an object`;
  const extra = Object.keys(spec).filter((k) => k !== 'network' && k !== 'filesystem');
  if (extra.length) return tr`the sandbox configuration has unknown entries: ${extra.join(tr`, `)}`;
  const walk = (v: unknown, path: string): string | undefined => {
    if (!v || typeof v !== 'object') return undefined;
    for (const [k, x] of Object.entries(v)) {
      if (/^(credentials|mask)/i.test(k))
        return tr`the sandbox configuration contains ${path}${k}: srt's credential masking is not used; only the gateway injects credentials, into request headers`;
      const hit = walk(x, `${path}${k}.`);
      if (hit) return hit;
    }
    return undefined;
  };
  return walk(spec, '');
}
