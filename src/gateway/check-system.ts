// For checks: really connects to a connected system once with its current credential. Code hosting lists the branches
// of a repository, Feishu lists the wikis it can see, and everything else reads the address given in the settings.

import { plural, tr } from '../lang/index.ts';
import { apiBase, type Issuers } from './issuers.ts';
import type { SystemConfig } from './systems.ts';
import { credentialHeader, gitUrl } from './verdict.ts';

const TIMEOUT_MS = 30_000;

export interface SystemCheck {
  /** Says what was checked when there is no problem. */
  good: string;
  problems: string[];
}

const why = (e: unknown) => {
  const { message, cause } = e as Error & { cause?: Error };
  return cause?.message || message;
};

/** Those registered as a group (`shop/*`) have no concrete name to try. */
async function repos(s: SystemConfig, issuers: Issuers): Promise<SystemCheck> {
  const named = [...s.resources, ...(s.sensitive ?? [])].filter((r) => !r.endsWith('/*'));
  const problems = await Promise.all(
    named.map(async (name) => {
      try {
        const key = await issuers.key(s, name.toLowerCase(), 'read');
        const r = await fetch(`${gitUrl(s, name)}/info/refs?service=git-upload-pack`, {
          headers: key ? [credentialHeader(s, key.value, true)] : [],
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await r.body?.cancel();
        return r.ok
          ? undefined
          : tr`Cannot fetch ${name} (${r.status}); check the repository name and what the credential can access`;
      } catch (e) {
        return tr`${name}: ${why(e)}`;
      }
    }),
  );
  return {
    good: named.length
      ? tr`Connected; ${named.length} ${plural(named.length, 'repository', 'repositories')} can be fetched`
      : tr`Connected (no single repository to verify)`,
    problems: [...new Set(problems.filter((p) => p !== undefined))],
  };
}

interface Spaces {
  code?: number;
  msg?: string;
  data?: { items?: { name?: string }[]; has_more?: boolean };
}

/** Lists the wikis the app can see, so that admins see what they have really opened up. */
async function feishu(s: SystemConfig, issuers: Issuers): Promise<SystemCheck> {
  try {
    const key = await issuers.key(s, 'docs', 'read');
    const r = await fetch(`${apiBase(s)}/wiki/v2/spaces?page_size=50`, {
      headers: key ? [credentialHeader(s, key.value, false)] : [],
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const said = (await r.json()) as Spaces;
    if (said.code !== 0)
      return { good: '', problems: [tr`The app is connected but cannot read wikis: ${said.msg} (${said.code})`] };
    const names = (said.data?.items ?? []).map((x) => x.name ?? tr`Untitled`);
    if (!names.length)
      return {
        good: '',
        problems: [tr`The app is connected but has no wiki to read. Add the app as a member of a wiki in Feishu`],
      };
    return {
      good: tr`Connected; wikis that can be read: ${names.join(tr`, `)}${said.data?.has_more ? tr` and more` : ''}`,
      problems: [],
    };
  } catch (e) {
    return { good: '', problems: [why(e)] };
  }
}

/** Reads the address given in check once. It was verified when connecting: it belongs to this system and only reads. */
async function address(s: SystemConfig, url: string, issuers: Issuers): Promise<SystemCheck> {
  const bad = (problem: string) => ({ good: '', problems: [problem] });
  try {
    const key = await issuers.key(s, '', 'read');
    if (key && !url.startsWith('https:'))
      return bad(tr`Plain HTTP is used, so the credential will not be sent; use HTTPS instead`);
    const r = await fetch(url, {
      headers: key ? [credentialHeader(s, key.value, false)] : [],
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await r.body?.cancel();
    if (r.ok) return { good: key ? tr`Connected; the credential works` : tr`Connection OK`, problems: [] };
    if (r.status === 401 || r.status === 403)
      return bad(tr`The credential is invalid or lacks permission (${r.status})`);
    return bad(tr`${new URL(url).host} returned ${r.status}; check the address`);
  } catch (e) {
    return bad(why(e));
  }
}

export function checkSystem(s: SystemConfig, issuers: Issuers): Promise<SystemCheck> {
  if (s.issue?.kind === 'feishu-app') return feishu(s, issuers);
  if (s.git !== undefined) return repos(s, issuers);
  if (s.check) return address(s, s.check, issuers);
  return Promise.resolve({
    good: tr`Connected (the settings have no check, so this cannot be verified automatically)`,
    problems: [],
  });
}
