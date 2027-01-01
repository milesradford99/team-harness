// How buttons look on Feishu cards (D-131). Cards only say what a button is for; its type, size and place in the row
// are decided here and nowhere else.
import type { CardButton } from '../contracts/index.ts';
import { plain } from './feishu-text.ts';

type Style = NonNullable<CardButton['style']>;

/** A button before it is drawn: one that calls back, or one that opens a link. */
export interface FeishuButton {
  label: string;
  does: object;
  style?: Style;
  confirm?: string;
}

/**
 * One size for all, or buttons next to each other differ in height: 28 px on desktop and mobile (Feishu's "Button"
 * documentation). The default there, medium, is 32 and 36.
 */
const SIZE = 'small';
const LOOK: Record<Style | 'plain', { type: string; place: number }> = {
  primary: { type: 'primary', place: 0 },
  plain: { type: 'default', place: 1 },
  danger: { type: 'danger', place: 1 },
  quiet: { type: 'default', place: 2 },
};
const lookOf = (b: Pick<FeishuButton, 'style'>) => LOOK[b.style ?? 'plain'];

export const buttonOf = (b: FeishuButton) => ({
  tag: 'button',
  text: plain(b.label),
  type: lookOf(b).type,
  size: SIZE,
  ...(b.confirm ? { confirm: { title: plain(b.label), text: plain(b.confirm) } } : {}),
  behaviors: [b.does],
});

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
export function buttonRow(buttons: FeishuButton[]): object[] {
  if (!buttons.length) return [];
  const columns = buttons
    .toSorted((a, b) => lookOf(a).place - lookOf(b).place)
    .map((b) => ({ tag: 'column', width: 'auto', vertical_align: 'center', elements: [buttonOf(b)] }));
  return [{ tag: 'column_set', flex_mode: 'flow', columns }];
}
