// Two things Pi and Antigravity lack compared with Claude Code, added through the system prompt: how to use memory, and
// reading a repository's rule file before working in it (D-59, D-60).
import type { TurnJob } from './agent.ts';

/**
 * They have no such memory, so this explains how Claude Code's auto memory works; directory, format and index are the
 * same (D-59).
 */
export const memoryGuide = (dir: string, index: string, readOnly = false) => `# auto memory
You have a memory that is kept across conversations in ${dir}/, one Markdown file per note. ${readOnly ? 'Read' : 'Read and write'} it with your ordinary file tools.
If the index below lists something related to the question, open that file and read it in full before you answer.
${readOnly ? '' : WRITING}
## Current index
${index}`;

const WRITING = `Save a note when someone corrects you, or tells you something that will be useful later and cannot be seen in the code. If there is already a note on it, update that one. Leave out how this task went. The format:

---
name: a short name
description: the point in one sentence, shown in the index
metadata:
  type: feedback
---

The note itself

type is user, feedback, project or reference. The index MEMORY.md is updated automatically, so leave it alone.
`;

/**
 * They only read rule files in the working directory and above it, not in subdirectories; Claude Code reads those
 * itself when it opens a file in a repository.
 */
export const REPO_RULES =
  'Before working in any repository on the list, read the AGENTS.md in its root, or CLAUDE.md if there is none. It has the rules of that repository.';

/** All of our part of the system prompt; the group's own instructions always come last (D-128). */
export const withSupplement = (text: string, { supplement }: TurnJob['req']) =>
  [text, supplement].filter(Boolean).join('\n\n');

/** The text for them: the common instructions followed by what is missing. */
export const missingGuide = ({ req, paths: p, append }: TurnJob) =>
  withSupplement(
    [
      append,
      req.repos?.length ? REPO_RULES : '',
      req.memory ? memoryGuide(p.notes, req.memory.index, req.readTools) : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    req,
  );
