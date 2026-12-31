// The diagram at the start of the wizard: how Feishu groups, Team Harness, the model, the code platform and the Harness
// repository relate.

import { tr } from '../../lang/index.ts';
import { type Html, html } from './html.ts';
import { type IconName, icon } from './icons.ts';

const W = 172;
const H = 52;
const box = (x: number, y: number, pic: IconName, name: string, sub: string, kind = '') =>
  html`<g class="${kind}"><rect x="${x}" y="${y}" width="${W}" height="${H}" rx="6"/><svg x="${x + 12}" y="${y + 18}" width="16" height="16">${icon(pic)}</svg><text x="${x + 38}" y="${y + 23}">${name}</text><text class="sub" x="${x + 38}" y="${y + 39}">${sub}</text></g>`;

export const wiring = (): Html =>
  html`<svg class="map" viewBox="0 0 640 228" role="img" aria-label="${tr`Messages in Feishu groups are handled by Team Harness on this machine, which connects to the model, the code platform and the Harness repository`}">
<path class="wire" d="M176 114H234M406 114H464M435 114V44H464M435 114V184H464"/>
${box(4, 88, 'groups', tr`Feishu groups`, tr`Members give tasks`)}${box(234, 88, 'server', 'Team Harness', tr`Runs on your machine`, 'mid')}
${box(464, 18, 'cpu', tr`Model`, tr`Understands, writes`)}${box(464, 88, 'branch', tr`Code platform`, tr`Code and PRs`)}${box(464, 158, 'book', tr`Harness repository`, tr`Rules, skills, notes`)}</svg>`;
