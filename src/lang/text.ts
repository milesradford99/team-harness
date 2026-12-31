// Looking up translations in a table, without reading files: the task page runs this in the browser (D-96).
export type Language = 'en' | 'zh';

/** The noun for a number, for the English text only: tr`${n} ${plural(n, 'note')}`. Translations leave this hole out. */
export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** The functions for one language; without a table the text stays in English. */
export function textIn(table: Map<string, string> | undefined) {
  /**
   * The text of a template as numbered holes, "Waiting for {0}", which is also its key in the table; translated if the
   * table has it. A translation may move the holes around.
   */
  const textOf = (strings: TemplateStringsArray): string => {
    const key = strings.reduce((text, s, i) => `${text}{${i - 1}}${s}`);
    return table?.get(key) ?? key;
  };
  /** Text shown to people: tr`Waiting for ${name}`. Text that is missing from the table is shown in English. */
  const tr = (strings: TemplateStringsArray, ...parts: (string | number | undefined)[]): string =>
    textOf(strings).replace(/\{(\d+)\}/g, (_, i) => String(parts[i]));
  /** Whole sentences one after another; Chinese puts no space between them. */
  const sentences = (...list: (string | undefined | false)[]) => list.filter(Boolean).join(table ? '' : ' ');
  return { textOf, tr, sentences };
}
