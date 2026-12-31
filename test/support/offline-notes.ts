// Notes when a Harness repository is connected but cannot be pushed to: there is nothing, and nothing could be saved.
import type { NoteBook } from '../../src/contracts/index.ts';

export const offlineBook = {
  open: async () => ({ workspace: { agentsMd: '', skills: [], systemAppend: '', notes: [] }, notes: [] }),
  personal: async () => [],
  index: async () => '',
  signature: () => undefined,
  harvest: async () => ({ notes: [], news: [], problem: '连不上' }),
} as unknown as NoteBook;
