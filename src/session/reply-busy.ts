// What the card says while a request is queued or running. All pure functions.
import { plural, tr } from '../lang/index.ts';
import type { Head } from './reply-follows.ts';
import type { ReplyView } from './reply-view.ts';

/** Why it is queued. Someone else's words are not merged into the running task, so it says why. */
export function queuedLines({ behind, front }: ReplyView): string[] {
  // The front handles one message at a time and each is quick; everyone's queue the same way.
  if (front) {
    const who = behind ? tr`${behind.name}'s message is being handled. ` : '';
    return [
      tr`${who}${behind && behind.ahead > 1 ? tr`${behind.ahead} are ahead of it. ` : ''}This one is handled automatically afterwards.`,
    ];
  }
  if (!behind) return [tr`Starts automatically when the previous task is done.`];
  const { name, own, ahead } = behind;
  if (own)
    return [
      ahead > 1
        ? tr`${ahead} tasks are ahead; it starts automatically after them.`
        : tr`Starts automatically when the previous task is done.`,
    ];
  return [
    tr`${name}'s task is running. ${ahead > 1 ? tr`${ahead} tasks are ahead in total. ` : ''}This message is handled automatically afterwards.`,
    tr`Every task only uses its own requester's access, so your message is not merged into ${name}'s task.`,
  ];
}

/**
 * Running. If it has answered and is only waiting for background jobs, it does not say it is still working: the answer
 * can already be read.
 */
export function doing({ now, waits, unread, background }: ReplyView): Head {
  const lines = waits.flatMap((w) => w.lines);
  const asides = unread ? [tr`Addition received; it is handled when the current step is done.`] : [];
  if (!background?.length)
    return { tone: 'working', title: now, lines, asides, buttons: [{ label: tr`Stop`, value: 'stop' }] };
  const what = tr`Still running: ${background.join(tr`, `)}. There may be updates when it is done.`;
  const title = tr`Answered; ${background.length} background ${plural(background.length, 'task is', 'tasks are')} still running`;
  return {
    tone: 'waiting',
    title,
    lines: [...lines, what],
    asides,
    buttons: [{ label: tr`Stop waiting`, value: 'stop' }],
  };
}
