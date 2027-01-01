// How buttons look on Feishu cards (D-131). Cards only say what a button is for; its type, size and place in the row
// are decided here and nowhere else.
import type { CardButton } from '../contracts/index.ts';

type Style = NonNullable<CardButton['style']>;
type Size = 'small' | 'tiny';

/** A button before it is drawn: one that calls back, or one that opens a link. */
export interface FeishuButton {
  label: string;
  does: object;
  style?: Style;
  confirm?: string;
}

/**
 * On desktop, small is 28 px high and tiny 24; on mobile both are 28 (Feishu's "Button" documentation). The default
 * there, medium, is 32 and 36.
 */
const LOOK: Record<Style | 'plain', { type: string; size: Size; place: number }> = {
  primary: { type: 'primary', size: 'small', place: 0 },
  plain: { type: 'default', size: 'small', place: 1 },
  danger: { type: 'danger', size: 'small', place: 1 },
  quiet: { type: 'default', size: 'tiny', place: 2 },
};
const lookOf = (b: FeishuButton) => LOOK[b.style ?? 'plain'];

const plain = (content: string) => ({ tag: 'plain_text', content });

export const opens = (url: string) => ({ type: 'open_url', default_url: url });

/** A link, such as the pull request, is the next step only if no button on the card is. */
export function withPrimary([first, ...rest]: FeishuButton[]): FeishuButton[] {
  if (!first) return [];
  const isLink = 'default_url' in first.does;
  return isLink && !first.style && !rest.some((b) => b.style === 'primary')
    ? [{ ...first, style: 'primary' }, ...rest]
    : [first, ...rest];
}

/** One row that wraps: the next step first, housekeeping last, otherwise in the order given. */
export function buttonRow(buttons: FeishuButton[], size?: Size): object[] {
  if (!buttons.length) return [];
  const columns = buttons
    .toSorted((a, b) => lookOf(a).place - lookOf(b).place)
    .map((b) => ({
      tag: 'column',
      width: 'auto',
      vertical_align: 'center',
      elements: [
        {
          tag: 'button',
          text: plain(b.label),
          type: lookOf(b).type,
          size: size ?? lookOf(b).size,
          ...(b.confirm ? { confirm: { title: plain(b.label), text: plain(b.confirm) } } : {}),
          behaviors: [b.does],
        },
      ],
    }));
  return [{ tag: 'column_set', flex_mode: 'flow', columns }];
}
