// Where each thing the executor reports goes on the request's card, and how the turn ends.
import type { DatabaseSync } from 'node:sqlite';
import type { TurnEvent } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { TopicAccess } from './access.ts';
import { warning } from './asides.ts';
import type { Bots } from './bots.ts';
import type { TopicNotes, TurnOutput } from './notes.ts';
import { planLine } from './plan-line.ts';
import type { Replies } from './replies.ts';
import type { Ending } from './reply-view.ts';
import type { Running } from './running.ts';
import type { ScheduleMessages } from './schedule-messages.ts';
import type { ScheduleRuns } from './schedule-runs.ts';
import { stampSteps } from './step-view.ts';
import type { SessionStore, Turn } from './store.ts';
import type { TaskSide } from './task-side.ts';
import { ToolErrors } from './tool-errors.ts';
import type { Role } from './turn-setup.ts';

export interface TurnProgressOptions {
  db: DatabaseSync;
  store: SessionStore;
  bots: Bots;
  replies: Replies;
  access: TopicAccess;
  notes: () => TopicNotes | undefined;
  running: Running;
  side: TaskSide;
  schedules: ScheduleRuns;
  arrivals: Pick<ScheduleMessages, 'listening' | 'heard'>;
  log: (msg: string) => void;
}

/** The part of what it says that is shown. */
type Says = Pick<Role, 'said' | 'writing'>;

/**
 * How this turn ended. error: the technical reason, only for the log; unread: it failed before starting, so the agent
 * did not receive what it was told.
 */
export type Result = Ending & { error?: string; unread?: true };

export class TurnProgress {
  readonly #o: TurnProgressOptions;
  readonly #errors: ToolErrors;

  constructor(o: TurnProgressOptions) {
    this.#o = o;
    this.#errors = new ToolErrors(o.db);
  }

  output(turn: Turn): TurnOutput {
    const set = (change: Parameters<Replies['update']>[1]) => this.#o.replies.update(turn.replyId, change);
    const fact = (text: string) => set((v) => void (v.facts.includes(text) || v.facts.push(text)));
    return {
      now: (text) => set({ now: text }),
      answer: (text) => set({ answer: text }),
      fold: (panel) => set((v) => void v.folds.push(panel)),
      fact,
      warn: (text) => fact(warning(text)),
    };
  }

  /** Runs it and writes everything the executor reports onto the card. */
  async follow(turn: Turn, events: AsyncIterable<TurnEvent>, out: TurnOutput, role: Says | undefined) {
    let result: Result = { how: 'ok' };
    let began = false;
    for await (const ev of events) {
      began ||= ev.type === 'session';
      if (ev.type === 'ended') {
        if (ev.outcome !== 'error') continue;
        this.#o.log(tr`Turn ${turn.id} failed: ${ev.error}`);
        result = { how: 'failed', said: ev.said ?? tr`The task failed`, error: ev.error ?? '', spent: ev.spent };
        if (!began) result.unread = true;
      } else if (role && ev.type === 'reply') await this.#show(turn, { ...ev, text: role.said(ev.text) }, out);
      else if (role && ev.type === 'writing') await this.#show(turn, { ...ev, text: role.writing(ev.text) }, out);
      else await this.#show(turn, ev, out);
    }
    return result;
  }

  /** Where on the card each thing the executor reports goes. */
  async #show(turn: Turn, ev: Exclude<TurnEvent, { type: 'ended' }>, out: TurnOutput) {
    const { store, replies, access, running, side, schedules, arrivals } = this.#o;
    const update = (change: Parameters<Replies['update']>[1]) => replies.update(turn.replyId, change);
    switch (ev.type) {
      case 'session':
        store.setAgentSession(turn.threadKey, this.#o.bots.of(turn).agent, ev.sessionId);
        running.listening(turn);
        side.mail.listening(turn);
        arrivals.listening(turn);
        break;
      case 'heard':
        running.heard(turn, ev.id);
        side.mail.heard(ev.id);
        arrivals.heard(turn, ev.id);
        break;
      case 'notice':
        out.warn(ev.text);
        break;
      case 'progress':
        update((v) => {
          v.now = ev.now;
          v.steps = stampSteps(v.steps, ev.steps, Date.now());
        });
        break;
      case 'toolFailed':
        this.#errors.add(turn.id, ev.tool, ev.said ?? '');
        break;
      case 'writing':
        update({ writing: ev.text });
        break;
      case 'background':
        // It has answered: the card changes from working to a result people can read, at once.
        replies.update(turn.replyId, { background: ev.tasks }, true);
        break;
      case 'reply': {
        const credit = this.#o.notes()?.credit(turn, ev.notesRead);
        update((v) => {
          v.answer = [v.answer, ev.text.trim()].filter(Boolean).join('\n\n');
          v.writing = '';
          if (credit) v.credit = credit;
        });
        break;
      }
      case 'plan':
        // Stored as text: it says how things were when this turn ended, and redrawing the card later does not change
        // it. The front speaks like in a normal chat and does not add it every time.
        if (turn.thread.thread) update({ plan: planLine(ev.windows) });
        break;
      case 'asked':
        update({ asking: { questions: ev.questions } });
        break;
      case 'notes': {
        const notes = this.#o.notes();
        // What others post must not end up in what every later session reads (D-135).
        if (schedules.reading(turn)) return notes?.leaveOut(turn, ev.files);
        const news = access.sensitive(turn)
          ? notes?.skipHarvest(turn, ev.files, out)
          : await notes?.harvest(turn, ev.files, ev.names, out);
        for (const panel of news ?? []) out.fold(panel);
      }
    }
  }
}
