// Chooses the channel by the configuration: the terminal (for trying out and tests) or Feishu.
import { createFeishuBots, createTerminalChannel, type FeishuBotsOptions, type Swap } from '../channels/index.ts';
import { feishuKey, otherBots, type Settings } from '../config/index.ts';
import type { ChannelAdapter } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { State } from './state.ts';

export type BrainChannel = ChannelAdapter & {
  /** Resolves when the channel ends (for the terminal, the end of input; Feishu does not end and exits on a signal). */
  readonly closed: Promise<void>;
  /** Whether it can receive messages now. */
  online(): boolean;
  /** The other bots that cannot receive messages, by the number of their Feishu app (D-88). */
  offline(): string[];
  /**
   * Reconnects bots that changed in the new configuration (D-109), see feishu-bots.ts. The terminal has nothing to
   * change.
   */
  change(s: Settings): Promise<Swap>;
};

export interface ChannelNeeds {
  secrets: State['secrets'];
  /** Who is speaking in the terminal channel. */
  user: string;
  /** What a bot is called now, by the number of its Feishu app. */
  nameOf(bot: string): string;
}

/** Which channel to use. Changing it needs a restart: the terminal one reads the process's own input. */
export const channelKind = (s: Settings) => (s.channel === 'terminal' || !s.feishu ? 'terminal' : 'feishu');

/**
 * The Feishu apps to connect. One without a Secret cannot connect and is shown as not connected in the admin console;
 * the other bots are not affected.
 */
function appsOf(s: Settings, { secrets, nameOf }: ChannelNeeds): FeishuBotsOptions & { missing: string[] } {
  const appSecret = secrets.get(feishuKey());
  if (!appSecret || !s.feishu)
    throw new Error(tr`The App Secret of the Feishu app is missing. Set it with team-harness key set feishu.`);
  const missing: string[] = [];
  const others = otherBots(s).flatMap(({ id, name, settings, feishuKey: key }) => {
    const appSecret = secrets.get(key);
    if (appSecret) return [{ ...settings.feishu, appId: id, name: () => nameOf(id), appSecret }];
    missing.push(id);
    console.error(
      tr`Bot "${name}" has no Feishu App Secret and is not connected. Authorize it again under "Bots" in the admin console.`,
    );
    return [];
  });
  return { first: { ...s.feishu, appSecret }, others, missing };
}

export function createChannel(s: Settings, needs: ChannelNeeds): BrainChannel {
  if (channelKind(s) === 'terminal') {
    const terminal = createTerminalChannel({ input: process.stdin, output: process.stdout, user: needs.user });
    return Object.assign(terminal, { online: () => true, offline: () => [], change: async () => () => () => {} });
  }
  let { missing, ...apps } = appsOf(s, needs);
  const { offline, change, ...all } = createFeishuBots(apps);
  return {
    ...all,
    offline: () => [...missing, ...offline()],
    // Never ends by itself.
    closed: new Promise<void>(() => {}),
    async change(next) {
      const found = appsOf(next, needs);
      const swap = await change(found);
      return () => {
        ({ missing } = found);
        return swap();
      };
    },
  };
}
