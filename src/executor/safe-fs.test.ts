// The brain does not follow links when it reads or writes a session directory outside the sandbox (INV-01): writing
// through one would overwrite the brain's own data, and reading through one would collect secrets as notes.
import assert from 'node:assert/strict';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { readNotes } from './safe-fs.ts';
import { prepare, sessionPaths } from './session-dir.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const WORKSPACE = { agentsMd: '# 规则\n', systemAppend: '', skills: [], notes: [] };

function setup() {
  const data = mkdtempSync(join(tmpdir(), 'th-fs-'));
  dirs.push(data);
  const secret = join(data, 'secrets.json');
  writeFileSync(secret, 'SECRET');
  const p = sessionPaths(data, 's1');
  prepare(p, WORKSPACE);
  return { data, secret, p };
}

describe('session directories do not follow links (INV-01)', () => {
  it('when a rule file or its parent directory is replaced by a link, the brain writes a new file in the session and the target stays as it was', () => {
    const { data, secret, p } = setup();
    rmSync(join(p.ws, 'AGENTS.md'));
    symlinkSync(secret, join(p.ws, 'AGENTS.md'));
    const outside = join(data, 'outside');
    mkdirSync(join(outside, 'skills/x'), { recursive: true });
    writeFileSync(join(outside, 'skills/x/SKILL.md'), 'KEEP');
    rmSync(join(p.ws, '.claude'), { recursive: true });
    symlinkSync(outside, join(p.ws, '.claude'));
    prepare(p, {
      agentsMd: '# 新规则\n',
      systemAppend: '',
      skills: [{ path: 'x/SKILL.md', content: 'NEW' }],
      notes: [],
    });
    assert.equal(readFileSync(secret, 'utf8'), 'SECRET');
    assert.equal(readFileSync(join(outside, 'skills/x/SKILL.md'), 'utf8'), 'KEEP');
    assert.ok(lstatSync(join(p.ws, 'AGENTS.md')).isFile());
    assert.equal(readFileSync(join(p.ws, '.claude/skills/x/SKILL.md'), 'utf8'), 'NEW');
  });

  it('collecting notes skips symlinks, hard links, directories and oversized files', () => {
    const { data, secret, p } = setup();
    symlinkSync(secret, join(p.notes, 'sym.md'));
    // The hard link uses a different file: the read function also checks the link count, and the two cases need
    // separate checks.
    const other = join(data, 'other.json');
    writeFileSync(other, 'OTHER');
    linkSync(other, join(p.notes, 'hard.md'));
    mkdirSync(join(p.notes, 'dir.md'));
    writeFileSync(join(p.notes, 'big.md'), 'x'.repeat(64 * 1024));
    writeFileSync(join(p.notes, 'ok.md'), 'OK');
    writeFileSync(join(p.notes, 'global/ok.md'), 'OK');
    const outside = join(data, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.md'), 'OUTSIDE');
    rmSync(join(p.notes, 'group'), { recursive: true });
    symlinkSync(outside, join(p.notes, 'group'));
    const got = readNotes(p.notes);
    assert.deepEqual(got?.files, [
      { path: 'ok.md', content: 'OK' },
      { path: 'global/ok.md', content: 'OK' },
    ]);
    assert.ok(got?.names.includes('big.md'), 'names the ones it did not read too, so they are not taken for deleted');
    rmSync(p.notes, { recursive: true });
    symlinkSync(join(p.root, '..', '..'), p.notes);
    assert.equal(readNotes(p.notes), undefined);
  });

  it('when the personal layer is replaced by a link, switching people removes only the link and leaves the files outside alone', () => {
    const { data, p } = setup();
    const outside = join(data, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'x.md'), 'KEEP');
    rmSync(join(p.notes, 'personal'), { recursive: true });
    symlinkSync(outside, join(p.notes, 'personal'));
    prepare(p, WORKSPACE, { index: 'I', personal: [{ path: 'personal/a.md', content: 'A' }] });
    assert.equal(readFileSync(join(outside, 'x.md'), 'utf8'), 'KEEP');
    assert.deepEqual(
      readNotes(p.notes)?.files.map((f) => f.path),
      ['MEMORY.md', 'personal/a.md'],
    );
  });
});
