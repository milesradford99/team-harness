// Built-in tools that cover many sites (D-79): what each site lists is complete, and checking a connection only reads
// (INV-08).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { BUILTINS } from './builtin.ts';

it('vendors covering many sites: each site has an address or website, verifying the connection and checking the sign-in use its own read-only commands, and the sign-in is on that site too', () => {
  for (const [id, b] of Object.entries(BUILTINS))
    for (const [name, s] of Object.entries(b.sites ?? {})) {
      // Sites reached directly list an address; sites opened in a browser list a website (D-93), and the platform no
      // longer connects to them directly.
      assert.ok(s.label && (s.browser ? s.browser.length && !s.hosts.length : s.hosts.length), name);
      const reads = [s.check, ...(s.logins ?? []).map((l) => l.check)];
      for (const c of reads) assert.ok(b.cli?.read.includes(c.slice(0, 2).join(' ')), `${id} ${c.join(' ')}`);
      for (const c of reads) assert.equal(c[0], name);
      assert.equal(!!s.browser, !!s.logins?.length, name);
      for (const { url } of s.logins ?? [])
        assert.ok(
          s.browser?.some((h) => `.${new URL(url).hostname}`.endsWith(`.${h}`)),
          url,
        );
      for (const c of [...(b.cli?.read ?? []), ...(b.cli?.write ?? [])])
        assert.ok(Object.hasOwn(b.sites ?? {}, c.split(' ')[0] as string), c);
    }
});
