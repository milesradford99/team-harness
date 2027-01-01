// What the service notes on a card (D-133): mostly how it went, but some say that something did not work and the
// requester may have to act. Those carry a mark, which shows in every channel, and come first.
const MARK = '⚠️ ';

export const warning = (text: string): string => `${MARK}${text}`;

/** Warnings first, otherwise in the order they were noted. */
export const warningsFirst = (facts: readonly string[]): string[] => {
  const isWarning = (f: string) => f.startsWith(MARK);
  return [...facts.filter(isWarning), ...facts.filter((f) => !isWarning(f))];
};
