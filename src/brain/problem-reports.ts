// Bug reports of Team Harness that an agent wrote while analyzing problems (D-136). Nothing is sent: they are kept here
// until an admin submits them with the link or copies them.
import { Versions } from '../config/index.ts';
import { AccessHistory } from '../policy/index.ts';
import { redactor } from './redact.ts';
import type { State } from './state.ts';

export const ISSUES = 'https://github.com/milesradford99/team-harness/issues';
const MAX_TITLE = 100;
const MAX_BODY = 5000;
/** GitHub answered 6,000 characters and refused 7,500 (docs/evidence.md). */
const MAX_LINK = 6000;
const CUT = '\n\n(Shortened. Please paste the full report here.)';

export interface BugReport {
  id: number;
  at: number;
  title: string;
  body: string;
}

/** Opens the form for a new issue, filled in. The person still reads and submits it. */
export function issueLink({ title, body }: Pick<BugReport, 'title' | 'body'>): string {
  const link = (text: string) => `${ISSUES}/new?${new URLSearchParams({ title, body: text })}`;
  if (link(body).length <= MAX_LINK) return link(body);
  const all = [...body];
  let [fits, over] = [0, all.length];
  while (over - fits > 1) {
    const half = Math.floor((fits + over) / 2);
    if (link(all.slice(0, half).join('') + CUT).length <= MAX_LINK) fits = half;
    else over = half;
  }
  return link(all.slice(0, fits).join('') + CUT);
}

export class ProblemReports {
  readonly #state: State;

  constructor(state: State) {
    this.#state = state;
    state.db.exec(`CREATE TABLE IF NOT EXISTS problem_reports (
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL
    )`);
  }

  /** The latest first. */
  list = (): BugReport[] =>
    this.#state.db
      .prepare('SELECT * FROM problem_reports ORDER BY id DESC LIMIT 20')
      .all()
      .map((r) => ({ id: Number(r.id), at: Number(r.at), title: String(r.title), body: String(r.body) }));

  remove = (id: number) => void this.#state.db.prepare('DELETE FROM problem_reports WHERE id = ?').run(id);

  /** The agent's tool: keeps it and returns what the agent passes on. */
  keep = (title: string, body: string): string => {
    if (!title.trim() || [...title].length > MAX_TITLE)
      throw new Error(`title must be one sentence of at most ${MAX_TITLE} characters.`);
    if (!body.trim() || [...body].length > MAX_BODY)
      throw new Error(`body must have at most ${MAX_BODY} characters. Shorten the log excerpts.`);
    const { db, secrets } = this.#state;
    const redact = redactor(secrets, new AccessHistory(db));
    const version = `Team Harness ${Versions.running ?? 'from source'}, Node ${process.versions.node}, ${process.platform}`;
    const report = { title: redact(title.trim()), body: `${redact(body.trim())}\n\n---\n${version}` };
    db.prepare('INSERT INTO problem_reports (at, title, body) VALUES (?, ?, ?)').run(
      Date.now(),
      report.title,
      report.body,
    );
    return `The report is ready and has not been sent. Put this link in your final answer and ask the requester to check the text before submitting it. Without a GitHub account they can copy it under "Runtime problems" on the "Service status" page of the admin console.

Link: ${issueLink(report)}

Title: ${report.title}

${report.body}`;
  };
}
