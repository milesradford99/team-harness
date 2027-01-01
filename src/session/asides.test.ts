// D-133: what did not work carries a mark and comes before how it went, so that small text is not overlooked.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { warning } from './asides.ts';
import { newView, render } from './reply-view.ts';

it('a warning is marked and comes first; the rest keeps its order', () => {
  const facts = ['Resumed.', warning('The file was not sent.'), 'Followed.'];
  const view = { ...newView(), phase: 'ended' as const, answer: 'Done', facts };
  assert.deepEqual(render(1, view, true).asides, ['⚠️ The file was not sent.', 'Resumed.', 'Followed.']);
});
