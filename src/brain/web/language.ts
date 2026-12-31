// Switching the language (D-123). It is fixed when a process starts, so this process hands the pages over to a new one,
// and the system service is restarted; tasks go on by themselves (D-89). One that runs in a terminal is left alone, and
// every page says that a restart is still needed (applying.ts).
import { writeSettings } from '../../config/index.ts';
import { language, tr } from '../../lang/index.ts';
import { boot } from '../service.ts';
import { type Act, type Part, type Screen, settingsOf, type Web } from './context.ts';
import type { Html } from './html.ts';
import { finished } from './layout.ts';
import { inTerminal, serviceOf } from './running.ts';
import { poll, press, waiting } from './ui.ts';

const other = language === 'en' ? 'zh' : 'en';

/** The button that switches to the other language, named in that language so whoever needs it finds it. */
export const switcher = (kind = 'quiet mini'): Html =>
  press('language', new Intl.DisplayNames([other], { type: 'language' }).of(other) ?? other, {
    kind,
    with: { to: other },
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
    return { go: 'language' };
  },
};

const back = (w: Web) => ({ go: finished(w) ? 'system' : '' });

/** Asked for by the waiting page: the process that takes over is not switching and sends the browser on. */
export const switchingPart: Part = (w) =>
  w.switching ? waiting(tr`Switching the language`) : { ...back(w), good: tr`The language was switched.` };

export const switchingPage = (w: Web): Screen | { go: string } =>
  w.switching
    ? { title: tr`Language`, at: 'system', body: poll('switching', waiting(tr`Switching the language`), 1000, 60) }
    : back(w);
