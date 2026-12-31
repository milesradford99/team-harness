// The public entry to permissions and approvals: createDesk serves the gateway and the session layer (choosing between
// the sandbox and direct rules per bot), Grants is only for commands on the machine, and AccessHistory lets the web
// pages read records.
export { AccessChanges, type ChangeNotice } from './changes.ts';
export { createAccess } from './desk.ts';
export { createDirectDesk } from './direct.ts';
export { checkNames, Grants, type ToolLevel, type Verb } from './grants.ts';
export { type AccessChange, AccessHistory, type PastTicket } from './history.ts';
export { createDesk } from './mixed.ts';
export type { Edge } from './relations.ts';
export { dropTemporary } from './restored.ts';
export { isPrivate } from './rules.ts';
export { TICKET_MS } from './tickets.ts';
