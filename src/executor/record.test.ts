// The view of a running turn (session-record.test.ts has the whole page): only what the turn added is read, as a long
// session has tens of megabytes before that.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, it } from 'node:test';
import { AGENTS } from './executor.ts';
import { readRecord, readRunning } from './record.ts';
import { sessionPaths } from './session-dir.ts';
import { sealTranscript, transcriptsIn } from './transcript.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'th-record-'));
after(() => rmSync(dataDir, { recursive: true, force: true }));
const agent = AGENTS['claude-code'];
const ID = '00000000-0000-4000-8000-000000000001';
const line = (type: string, content: unknown) =>
  `${JSON.stringify({ type, timestamp: '2026-12-29T00:00:00.000Z', message: { content } })}\n`;

it('starts where the last turn ended; results join their calls, a half-written line waits, and a link is not followed', () => {
  const p = sessionPaths(dataDir, 's1');
  const records = transcriptsIn(p.config, agent);
  const file = join(records.root, '-work', `${ID}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  const o = { dataDir, agent: 'claude-code' as const };
  const running = () => readRunning(o, { key: 's1', sessionId: ID }).map((e) => ('text' in e ? e.text : e.kind));
  assert.deepEqual(running(), [], 'nothing written yet');

  writeFileSync(file, line('user', '第一句') + line('assistant', [{ type: 'text', text: '第一答' }]));
  assert.deepEqual(running(), ['第一句', '第一答'], 'the first turn has nothing before it');
  sealTranscript(records, p, ID);
  assert.deepEqual(running(), []);

  appendFileSync(file, line('user', '第二句'));
  appendFileSync(file, line('assistant', [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]));
  appendFileSync(file, line('user', [{ type: 'tool_result', tool_use_id: 't1', content: '结果' }]));
  const text = line('assistant', [{ type: 'text', text: '第二答' }]);
  appendFileSync(file, text.slice(0, 40));
  assert.deepEqual(running(), ['第二句', 'tool']);
  const call = readRunning(o, { key: 's1', sessionId: ID }).at(-1);
  assert.equal(call?.kind === 'tool' && call.result?.text, '结果');
  appendFileSync(file, text.slice(40));
  assert.deepEqual(running(), ['第二句', 'tool', '第二答']);
  assert.equal(readRecord(o, { key: 's1', sessionId: ID }).entries.length, 5);

  renameSync(file, `${file}.bak`);
  symlinkSync(`${file}.bak`, file);
  assert.deepEqual(running(), []);
});
