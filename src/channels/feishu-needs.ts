// The permissions, events and callbacks the Feishu app needs: what each is for and what happens without it. Creating
// the app, adding permissions and checks all start from here.
import { tr } from '../lang/index.ts';

export interface FeishuNeed {
  scope: string;
  /** Having any one of these also counts. */
  or?: string[];
  /** What it makes possible. */
  what: string;
  /** What happens without it. */
  without: string;
  /** Nothing works without it; if not set, only some features are affected. */
  must?: true;
}

export const FEISHU_NEEDS: FeishuNeed[] = [
  {
    scope: 'im:message.group_at_msg:readonly',
    what: tr`Receive messages that mention the bot in groups`,
    without: tr`The bot cannot respond to any mention`,
    must: true,
  },
  {
    scope: 'im:message.p2p_msg:readonly',
    what: tr`Receive private messages`,
    without: tr`The bot cannot be used in private chats`,
  },
  {
    scope: 'im:message:send_as_bot',
    or: ['im:message'],
    what: tr`Reply in threads and send approvals privately`,
    without: tr`The bot cannot send messages`,
    must: true,
  },
  {
    scope: 'im:chat:readonly',
    or: ['im:chat:read', 'im:chat'],
    what: tr`Read group names and recognize external groups`,
    without: tr`Internal and external groups cannot be told apart, so the bot does not respond in any group`,
    must: true,
  },
  {
    scope: 'im:chat.members:read',
    or: ['im:chat:read', 'im:chat'],
    what: tr`Read the names of group members`,
    without: tr`Some members are shown only as "User", and admins cannot be chosen by name`,
  },
  {
    scope: 'im:chat.announcement:read',
    what: tr`Read the group announcement`,
    without: tr`The agent does not follow what is in the group announcement`,
    must: true,
  },
  {
    scope: 'im:message.group_msg',
    what: tr`Read the discussion before the bot was mentioned`,
    without: tr`The agent only sees the message that mentions the bot, without context`,
  },
  {
    scope: 'im:message.group_msg.include_bot:read',
    what: tr`Receive what other bots post in a group`,
    without: tr`Tasks that run for messages are not started by messages from other bots`,
  },
  {
    scope: 'im:message:readonly',
    or: ['im:message'],
    what: tr`Read earlier messages in a thread`,
    without: tr`The agent lacks the earlier context of the thread`,
  },
  {
    scope: 'im:message:update',
    or: ['im:message', 'im:message:send_as_bot'],
    what: tr`Update cards that were already sent`,
    without: tr`Results are sent as new cards because the original card cannot be updated`,
  },
  {
    scope: 'cardkit:card:write',
    what: tr`Stream answers as they are written`,
    without: tr`Answers appear only once they are complete`,
  },
  {
    scope: 'im:message.reactions:write_only',
    what: tr`Add an emoji reaction when a message is received`,
    without: tr`There is no sign of receipt before the answer starts`,
  },
  {
    scope: 'im:resource',
    or: ['im:resource:upload'],
    what: tr`Send images and files to threads`,
    without: tr`Files made by the agent cannot be sent to the thread`,
  },
  {
    scope: 'im:chat.members:write_only',
    or: ['im:chat'],
    what: tr`Add members and other bots to the team group`,
    without: tr`Members and bots must be added to the team group by hand when moving scheduled tasks`,
  },
  {
    scope: 'im:chat:create',
    or: ['im:chat'],
    what: tr`Create a topic group automatically`,
    without: tr`A group must be created in Feishu by hand and the bot added to it`,
  },
  {
    scope: 'application:application:self_manage',
    what: tr`Check the event and callback settings of the app`,
    without: tr`These settings cannot be checked automatically; mention the bot in a group to verify them`,
  },
];

export const FEISHU_EVENT = 'im.message.receive_v1';
export const FEISHU_CALLBACK = 'card.action.trigger';

/** In the form accepted by the batch import of permissions on the Open Platform. */
export const feishuScopesJson = () =>
  JSON.stringify({ scopes: { tenant: FEISHU_NEEDS.map((n) => n.scope), user: [] } }, null, 2);
