// Step one: says what will be installed and checks whether this machine meets the requirements.

import { tr } from '../../lang/index.ts';
import { type Act, hasSandboxed, type View } from './context.ts';
import { machineFine } from './guide.ts';
import { html, trHtml } from './html.ts';
import { wiring } from './map.ts';
import { computer, repairBox, repairRunning } from './repair.ts';
import { aside, button, checks, form, head, more, next, row, rows, sheet } from './ui.ts';

export const machineStep: View = (w) => {
  const sandboxed = hasSandboxed(w);
  const list = computer(w, sandboxed);
  const box = repairBox(w, list, 'guide/machine', sandboxed);
  const broken = list.filter((c) => c.level === 'fail');
  const warned = list.filter((c) => c.level === 'warn');
  // If only what the sandbox needs is missing, direct mode still works.
  const noSandbox =
    sandboxed &&
    machineFine(w, false) &&
    html`<a href="guide/model?with=direct">${tr`Use direct mode instead of the sandbox`}</a><span class="small">${tr`No sandbox and no approvals; only suitable for one person or a small team that trusts each other completely`}</span>`;
  // A warning here means that the shared environment cannot be built. In the sandbox that is worth a decision instead
  // of finding out later: repair it, or go on without.
  const undecided = sandboxed && warned.length > 0;
  const again =
    !repairRunning(w) &&
    form('recheck', tr`Checking`, html`<div class="end onward">${button(tr`Check again`, box ? 'quiet' : '')}</div>`);
  const without = html`<a href="guide/model">${tr`Use the tools of this machine for now`}</a><span class="small">${tr`Tools installed outside the system directories may not work. Once the problem is solved, new threads use the shared environment automatically`}</span>`;
  const body = broken.length
    ? html`${head(tr`The runtime environment does not meet the requirements`, tr`Solve the problems below to continue.`)}${box}${sheet(checks(broken))}${sheet(more(tr`Other checks`, checks(list.filter((c) => c.level !== 'fail'))))}${again}${noSandbox && aside(noSandbox)}`
    : html`${head(tr`Install Team Harness`, tr`Only the model and Feishu have to be set up; the rest is automatic. Every step is verified on the spot and the progress is saved, so you can leave at any time and continue later.`)}
${box}${wiring()}
${sheet(
  undecided ? '' : rows([row({ lamp: 'ok', title: tr`The runtime environment passed all checks` })]),
  warned.length ? checks(warned) : '',
  more(tr`Details of the checks`, checks(list.filter((c) => c.level !== 'warn'))),
  more(
    tr`Where data is stored`,
    html`<p>${trHtml`The configuration, credentials and records are in <code>${w.state.dataDir}</code> and can only be read by the current operating system user. Once Feishu is connected, a service that starts with the machine is installed; you can disable it in the admin console.`}</p>`,
  ),
)}${undecided ? html`${again}${aside(without)}` : next('guide/model', tr`Start the setup`)}`;
  return { title: tr`Runtime environment`, at: 'guide/machine', body };
};

export const recheck: Act = (w) => {
  w.computer = undefined;
  return {
    go: 'guide/machine',
    ...(machineFine(w) && !(hasSandboxed(w) && computer(w).some((c) => c.level === 'warn'))
      ? { good: tr`The runtime environment passed all checks.` }
      : { bad: tr`Some checks still do not pass.` }),
  };
};
