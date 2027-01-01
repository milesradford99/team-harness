// Answering the agent's questions by choosing (D-63, D-132): who may, what it becomes, and when the options stop
// counting. A task's questions are asked in the main chat as well, and answering in either place settles both.
import type { Card, CardClick, CardFeedback, Identity } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import { answerLine, answerPrompt, answersOf, choicesOf, moreOf, quoted } from './questions.ts';
import type { Replies } from './replies.ts';
import type { ReplyView } from './reply-view.ts';
import { sameOne } from './running.ts';
import type { SessionStore } from './store.ts';
import type { TaskStore } from './task-store.ts';
import { ANSWER, ASKED, numberOf } from './turn-kinds.ts';

export interface ChoicesOptions {
  store: SessionStore;
  tasks: TaskStore;
  replies: Replies;
  kick: (threadKey: string) => void;
  follow: (p: Promise<unknown>) => void;
}

const no = (text: string): CardFeedback => ({ ok: false, text });

export class Choices {
  readonly #o: ChoicesOptions;

  constructor(o: ChoicesOptions) {
    this.#o = o;
  }

  /** The task's request whose questions this card in the main chat passes on, while they still wait for an answer. */
  #about(id: number): number | undefined {
    const { store, replies } = this.#o;
    const first = store.turn(id);
    const asked = store.turn((first && numberOf(first, ASKED)) ?? 0);
    const waits = asked && store.latest(asked.replyId)?.id === asked.id && replies.view(asked.replyId).asking;
    return waits ? asked.replyId : undefined;
  }

  /** The front's message about a task's questions gets the same options as the card in the thread. */
  dress = (id: number, v: ReplyView, card: Card): Card => {
    const about = v.offers && v.phase === 'ended' ? this.#about(id) : undefined;
    const asking = about && this.#o.replies.view(about).asking;
    if (!asking) return card;
    const { lines, buttons, panels, ...rest } = choicesOf(asking);
    const question = rest.form ? [] : asking.questions.map((q) => q.question);
    return {
      ...card,
      lines: [...card.lines, ...question, ...lines],
      buttons: [...card.buttons, ...buttons],
      panels: [...panels, ...card.panels],
      ...rest,
    };
  };

  /** The choices are the requester's next command, so only they can make them (INV-03). */
  press(id: number, click: CardClick): CardFeedback {
    const { store, replies, kick } = this.#o;
    const { by } = click;
    const replyId = this.#about(id) ?? id;
    const first = store.turn(replyId);
    const last = store.latest(replyId);
    const { asking } = replies.view(replyId);
    if (!first || !last || !asking) return no(tr`This question has been answered`);
    if (!sameOne(first.commander, by))
      return no(tr`Only ${first.commander.name} can answer this. Others can reply in the thread and mention the bot`);
    const answers = answersOf(asking, click);
    const more = moreOf(click);
    if (!answers) return no(tr`Answer every question before submitting`);
    if (store.follow(first, `${ANSWER}${last.id}`, answerPrompt(asking, answers, more)) === undefined)
      return no(tr`This question has been answered`);
    const lines = answers.map(answerLine);
    const added = more ? tr` Also: ${quoted(more)}.` : '';
    const chose = tr`${by.name} answered: ${lines.join(tr` / `)}.${added}`;
    this.#withdraw(replyId, chose);
    replies.proceed(replyId, tr`Answer received; continuing`);
    replies.update(replyId, (v) => void v.facts.push(chose));
    kick(first.threadKey);
    return { ok: true, text: answers.length > 1 || answers[0]?.words ? tr`Submitted` : tr`Chose ${lines[0]}` };
  }

  /**
   * The requester said something new in the thread instead of choosing: the options no longer count, or clicking them
   * later would bring back a question the conversation has left behind.
   */
  passed(threadKey: string, by: Identity) {
    const { store, replies, follow } = this.#o;
    for (const id of replies.asking(threadKey)) {
      const first = store.turn(id);
      if (!first || !sameOne(first.commander, by)) continue;
      const facts = [...replies.view(id).facts, tr`${by.name} replied with a new message.`];
      follow(replies.touch(id, { asking: undefined, seen: true, facts }));
      this.#withdraw(id);
    }
  }

  /** A request started again or stopped: if its questions are settled, the main chat no longer offers the options. */
  changed(replyId: number) {
    if (!this.#o.replies.view(replyId).asking) this.#withdraw(replyId);
  }

  #withdraw(replyId: number, chose?: string) {
    const { tasks, replies, follow } = this.#o;
    const told = tasks.askedBy(replyId);
    const view = told === undefined ? undefined : replies.view(told);
    if (told === undefined || !view?.offers) return;
    follow(replies.touch(told, { offers: undefined, ...(chose ? { facts: [...view.facts, chose] } : {}) }));
  }
}
