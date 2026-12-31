// Switching the language (D-123). It is fixed when a process starts, so this process hands the pages over to a new one,
// and the system service is restarted; tasks go on by themselves (D-89). One that runs in a terminal is left alone, and
// every page says that a restart is still needed (applying.ts).
import { writeSettings } from '../../config/index.ts';
import { language, tr } from '../../lang/index.ts';
import { boot } from '../service.ts';
import { type Act, type Part, type Screen, settingsOf, type Visit, type Web } from './context.ts';
import { type Html, html } from './html.ts';
import { finished } from './layout.ts';
import { inTerminal, serviceOf } from './running.ts';
import { head, poll, press, waiting } from './ui.ts';

const other = language === 'en' ? 'zh' : 'en';

/**
 * The button that switches to the other language, named in that language so whoever needs it finds it. step: the step of
 * the setup wizard it is on, which stays selected and comes back afterwards.
 */
export const switcher = (step = ''): Html =>
  press('language', new Intl.DisplayNames([other], { type: 'language' }).of(other) ?? other, {
    kind: 'quiet mini',
    with: { to: other, step },
  });

const HEAD_START_MS = 500;

export const languageActs: Record<string, Act> = {
  language: (w, f) => {
    const to = f.get('to') === 'en' ? 'en' : 'zh';
    const now = settingsOf(w);
    if (now) writeSettings(w.state.dataDir, { ...now, language: to });
    if (!w.moved) return { bad: tr`Saved. Run team-harness again to see the pages in the new language.` };
    w.switching = true;
    // The browser opens the waiting page first; then this process is gone for a moment.
    setTimeout(async () => {
      // If the service does not come up, "Service status" says why.
      if (serviceOf(w).state !== 'off' && !inTerminal(w))
        await boot(w.state, w.runner).catch((e: Error) => console.error(e.message));
      w.moved?.('', { TEAM_HARNESS_LANGUAGE: to });
    }, HEAD_START_MS);
    return { go: f.get('step') ? `language?step=${stepIn(f.get('step'))}` : 'language' };
  },
};

/** The steps that have the button (layout.ts); anything else counts as the first. */
const stepIn = (step: string | null | undefined) => (step === 'model' ? 'model' : 'machine');

const place = (w: Web, v: Visit) => (finished(w) ? 'system' : `guide/${stepIn(v.q.get('step'))}`);

/** Asked for by the waiting page: the process that takes over is not switching and sends the browser on. */
export const switchingPart: Part = (w, v) =>
  w.switching ? waiting(tr`Switching the language`) : { go: place(w, v), good: tr`The language was switched.` };

export function switchingPage(w: Web, v: Visit): Screen | { go: string } {
  const at = place(w, v);
  if (!w.switching) return { go: at };
  const title = tr`Language`;
  const wait = poll(`switching?step=${stepIn(v.q.get('step'))}`, waiting(tr`Switching the language`), 1000, 60);
  // The admin console writes the title above the page by itself, the wizard does not.
  return { title, at, body: finished(w) ? wait : html`${head(title)}${wait}` };
}
