// Makes one web page of the prompts agents receive, shown the same way as the "Prompts" page of the admin console
// (D-84).
//   npm run docs:prompts                 Claude Code and Pi
//   npm run docs:prompts -- --all        Antigravity too; downloads about 110 MB the first time
// The agents' own prompts are not ours, so the page is not committed; it goes to dist/.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Captured, SCENES, type Scene } from '../src/brain/prompts/rehearse.ts';
import { capturedView, catalogView } from '../src/brain/web/console/prompt-view.ts';
import { STYLE } from '../src/brain/web/console/style.ts';
import { type Html, html } from '../src/brain/web/html.ts';
import { AGENT_NAMES } from '../src/config/index.ts';
import { locale } from '../src/lang/index.ts';
import { promptStage } from '../test/support/prompt-stage.ts';
import { ROOT } from './governance/lib.ts';
import { catalog } from './prompts.ts';
import { say } from './prompts-tools.ts';

const OUT = join(ROOT, 'dist/prompts.html');
const more = process.argv.includes('--all');
const root = mkdtempSync(join(tmpdir(), 'th-prompts-'));
const views: { id: string; name: string; body: Html }[] = [];
try {
  const stage = await promptStage(root, { antigravity: more });
  for (const agent of ['claude-code', 'pi', ...(more ? ['antigravity' as const] : [])] as const) {
    const got: Captured = await stage.capture(agent);
    const id = (scene: Scene) => `${agent}-${scene}`;
    for (const [scene, name] of Object.entries(SCENES) as [Scene, string][]) {
      const body = capturedView(got, scene, (s) => `#${id(s)}`, `${id(scene)}-`);
      views.push({ id: id(scene), name: `${AGENT_NAMES[agent]} · ${name}`, body });
    }
  }
  stage.close();
} finally {
  rmSync(root, { recursive: true, force: true });
}
views.push({ id: 'all', name: say('All pieces', '全部片段'), body: catalogView(catalog()) });

/**
 * The part of the address after # says which one to show. If it names a group, the one containing it is shown and
 * the group opened.
 */
const SCRIPT = `
const views = [...document.querySelectorAll('.view')];
const pick = document.querySelector('select');
const show = () => {
  const [at] = decodeURIComponent(location.hash.slice(1)).split('#').slice(-1);
  const now = views.filter((v) => at.startsWith(v.id)).sort((a, b) => b.id.length - a.id.length)[0] ?? views[0];
  for (const v of views) v.hidden = v !== now;
  pick.value = now.id;
  const box = document.getElementById(at);
  if (box?.open === false) box.open = true;
  if (box) box.scrollIntoView(); else scrollTo(0, 0);
};
pick.addEventListener('change', () => { location.hash = pick.value; });
addEventListener('hashchange', show);
show();`;

const page = html`<title>${say('The prompts agents receive', '智能体收到的提示词')}</title><div class="main"><main><div class="top"><div><h1>${say('Prompts', '提示词')}</h1><p class="lead">${say('Everything an agent receives when it starts working. Open any part to read it in full.', '智能体开始工作时收到的全部内容，展开任意一段可以阅读原文。')}</p></div></div><div class="bar"><select aria-label="${say('Agent and situation', '智能体和场景')}">${views.map((v) => html`<option value="${v.id}">${v.name}</option>`)}</select></div>${views.map((v) => html`<div class="view" id="${v.id}">${v.body}</div>`)}</main></div>`;
mkdirSync(join(ROOT, 'dist'), { recursive: true });
writeFileSync(
  OUT,
  `<!DOCTYPE html><html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${page.text}<style>${STYLE}\nbody { display: block; }</style><script>${SCRIPT}</script></html>`,
);
console.log(`Done. Open in a browser: ${OUT}`);
