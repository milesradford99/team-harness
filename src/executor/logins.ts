// How each kind of account signs in (D-90, D-92). To support another, add a line here.
import { antigravityLogin } from './antigravity-login.ts';
import { claudeLogin } from './claude-login.ts';
import type { LoginWay } from './login.ts';

export type LoginKind = 'claude' | 'antigravity';

export const LOGINS: Record<LoginKind, LoginWay> = { claude: claudeLogin, antigravity: antigravityLogin };
