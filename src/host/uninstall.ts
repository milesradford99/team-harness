// `team-harness vm uninstall`: deletes the virtual machine with all the data in it, after a backup and only when the name
// has been typed.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { tr } from '../lang/index.ts';
import { ask, hold } from './control.ts';
import { withFiles } from './files.ts';
import { note } from './home.ts';
import { limaCache, noAutostart, removeProgram } from './system.ts';
import type { Vm } from './vm.ts';

const NAME = 'team-harness';

/** The images Lima keeps after a download; its other files may belong to other virtual machines of this account. */
function dropImages() {
  const yaml = readFileSync(new URL('./vm.yaml', import.meta.url), 'utf8');
  for (const [, url = ''] of yaml.matchAll(/^- location: (\S+)$/gm)) {
    const name = createHash('sha256').update(url).digest('hex');
    rmSync(join(limaCache(), name), { recursive: true, force: true });
  }
}

export async function uninstall(vm: Vm, words: string[]): Promise<string> {
  hold();
  console.log(
    tr`This deletes the virtual machine on this computer with everything in it: settings, credentials, task records and projects that are only stored there.`,
  );
  if (words.includes('--no-backup')) console.log(tr`No backup is made.`);
  else {
    if (!(await vm.running()))
      throw new Error(
        tr`A backup needs the virtual machine to run: team-harness vm start. To delete without a backup: team-harness vm uninstall --no-backup`,
      );
    await withFiles(vm, ['backup', homedir()], async () => 1, console.log)?.catch((e: Error) => {
      throw new Error(
        tr`The backup failed, so nothing was deleted: ${e.message} To delete without a backup: team-harness vm uninstall --no-backup`,
      );
    });
  }
  const line = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await Promise.race([
    line.question(tr`Type ${NAME} to delete it: `),
    new Promise<string>((done) => line.once('close', () => done(''))),
  ]);
  line.close();
  if (typed.trim() !== NAME) throw new Error(tr`Nothing was deleted.`);
  const gone = await noAutostart(() =>
    console.log(tr`To stop starting it, the system asks for your password or your permission.`),
  );
  if (!gone) throw new Error(tr`Starting with this computer could not be removed, so nothing was deleted.`);
  if (!(await ask('stop')) && (await vm.running())) await vm.stop();
  if (await vm.status()) await vm.remove();
  dropImages();
  removeProgram(note('command'));
  return tr`Deleted.`;
}
