// Manual takeover: someone continues a session with their own agent on the machine of the service (the caller holds the
// lock of INV-09). The agent can write to the session's configuration directory, so starting claude with it outside the
// sandbox would run any hooks planted there as this person. So only the transcript is copied into the person's own
// configuration directory and copied back afterwards: their own login and settings are used, and no login is left in
// the session directory (INV-01). In direct mode the transcript is in their own configuration directory already;
// nothing is copied, and handing back only notes its current state.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import type { AgentName, Own } from './agent.ts';
import { AGENTS } from './executor.ts';
import { readRegular, writeFile } from './safe-fs.ts';
import { sessionPaths } from './session-dir.ts';
import { checkTranscript, locate, seal, transcriptsIn } from './transcript.ts';

export interface Takeover {
  /** The command to run in another terminal. */
  command: string;
  /** Hands back to the session what was done and removes the copy. */
  finish(): void;
}

export interface TakeoverOptions {
  dataDir: string;
  agent: AgentName;
  /** Only in direct mode. */
  direct?: Own | undefined;
  /** The command that runs a separately signed-in Claude Code in place of claude (D-78). */
  ownClaude?: string;
}

const MAX_BYTES = 256 * 1024 * 1024;

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function takeover(
  { dataDir, agent: name, direct, ownClaude }: TakeoverOptions,
  key: string,
  sessionId: string,
): Takeover {
  const agent = AGENTS[name];
  if (name === 'antigravity' && direct?.home) {
    throw new Error(
      tr`The terminal interface of Antigravity cannot use a separately signed-in account, so this session cannot be taken over. Continue in the thread.`,
    );
  }
  const p = sessionPaths(dataDir, key);
  const own = direct?.home ?? agent.ownConfig();
  const records = transcriptsIn(direct ? own : p.config, agent);
  const file = locate(records, sessionId);
  if (checkTranscript(records, p, sessionId) === 'changed') {
    throw new Error(
      tr`The history of this session was changed, so it can no longer be used. Submitting another task in the thread creates a new session.`,
    );
  }
  const text = file && readRegular(join(records.root, file), MAX_BYTES);
  if (!file || text === undefined)
    throw new Error(tr`The conversation of this session was not saved, so it cannot be taken over.`);
  if (!direct && !existsSync(p.ws)) {
    throw new Error(
      tr`This thread has not been used for a long time and its working directory was recycled. Mention the bot in the thread to submit a task first, then take over when it is done.`,
    );
  }
  const resume = agent.resumeCommand(quote(sessionId), direct?.home && ownClaude);
  const model = direct?.model ? ` --model ${quote(direct.model)}` : '';
  const effort = direct?.effort ? ` ${agent.effortFlag} ${quote(direct.effort)}` : '';
  const cwd = direct?.dir ?? p.ws;
  const start = `${resume}${model}${effort}`;
  const command = `cd ${quote(cwd)} && ${(direct && agent.withWindow?.(start, direct, cwd)) ?? start}`;
  if (direct) return { command, finish: () => seal(records, p, sessionId, file) };

  const { dir } = agent.transcripts;
  const mine = join(own, dir, file);
  // If the terminal was closed halfway last time, what was done is still in this copy; carry on with it.
  const kept = readRegular(mine, MAX_BYTES);
  if (!kept?.startsWith(text)) writeFile(own, join(dir, file), text);
  return {
    command,
    finish() {
      const done = readRegular(mine, MAX_BYTES);
      if (done === undefined) throw new Error(tr`Cannot read ${mine}, so the session was not handed back.`);
      writeFile(p.config, join(dir, file), done);
      seal(records, p, sessionId, file);
      rmSync(mine);
    },
  };
}
