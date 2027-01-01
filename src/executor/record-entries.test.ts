// Conversations replaced by a new one (D-130) stay readable: for the agent, and on the session page of the admin
// console. In direct mode the directory also holds conversations of other threads, which must not show up, and after a
// switch of accounts (D-105) an older, shorter copy can be left in another one.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it } from 'node:test';
import { claudeCode } from './claude-code.ts';
import { readRecord } from './record.ts';
import { pastEntries } from './record-entries.ts';
import { transcriptsIn } from './transcript.ts';

const at = (s: number) => new Date(Date.UTC(2027, 0, 1, 0, 0, s)).toISOString();
const asked = (s: number, content: string) => ({ type: 'user', timestamp: at(s), message: { content } });
const did = (s: number, ...content: object[]) => ({ type: 'assistant', timestamp: at(s), message: { content } });

it('an earlier conversation: what was sent, said and done without thoughts; the longest copy of any account; none of other threads', () => {
  const dir = mkdtempSync(join(tmpdir(), 'th-past-'));
  try {
    const write = (home: string, id: string, lines: object[]) => {
      const folder = join(dir, home, 'projects', 'ws');
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n'));
    };
    const old = [
      asked(1, '修翻页'),
      did(
        2,
        { type: 'thinking', thinking: '想一想' },
        { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } },
      ),
      asked(3, ''),
      did(4, { type: 'text', text: '修好了' }),
    ];
    old[2] = {
      type: 'user',
      timestamp: at(3),
      message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'a.ts' }] } as never,
    };
    write('one', 'old', old.slice(0, 1));
    write('two', 'old', old);
    write('one', 'now', [asked(9, '接着说')]);
    write('one', 'other', [asked(5, '别的话题')]);

    const past = pastEntries(claudeCode, transcriptsIn(join(dir, 'two'), claudeCode), 'old');
    assert.deepEqual(
      past.map((e) => [e.kind, e.text]),
      [
        ['received', '修翻页'],
        ['tool', 'Bash {"command":"ls"}\na.ts'],
        ['said', '修好了'],
      ],
    );
    assert.deepEqual(pastEntries(claudeCode, transcriptsIn(join(dir, 'two'), claudeCode), 'gone'), []);

    const o = { dataDir: dir, agent: 'claude-code' as const, direct: { home: join(dir, 'one') } };
    const earlier = { ids: ['old', 'now'], homes: [join(dir, 'one'), join(dir, 'two')] };
    const { entries } = readRecord(o, { key: 'k', sessionId: 'now', earlier });
    assert.deepEqual(
      entries.flatMap((e) => (e.kind === 'received' || e.kind === 'said' ? [e.text] : [])),
      ['修翻页', '修好了', '接着说'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
