// Prompts do not grow unnoticed (D-111): what every turn carries has a limit, by author and situation. Checked in
// test/contracts/prompts.test.ts, which runs before pushing.

/**
 * Estimated tokens, without chat messages and the team's own content. It guards against every upgrade and every
 * new tool adding a few hundred tokens that nobody notices, until months later we are back where we were
 * (24,000 for an empty task without a limit). The numbers are the actual use plus 200 to 600: rewording a few
 * sentences stays below them, another tool or paragraph does not. Tasks and threads include the three
 * background-task tools (D-102), which only direct mode has.
 * How characters become tokens was measured with real requests (docs/evidence.md).
 * Users never see this limit; beyond it the test fails and names the part, its size and what to do.
 */
export const LIMITS = {
  'claude-code': {
    agent: { front: 3100, task: 14_700, topic: 14_700 },
    'Team Harness': { front: 9900, task: 7800, topic: 5100 },
  },
  pi: {
    agent: { front: 1400, task: 2300, topic: 2300 },
    'Team Harness': { front: 10_100, task: 8900, topic: 6200 },
  },
};
