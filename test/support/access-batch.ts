// Runs several commands that change permissions or connect systems in one process, through the same code as typing
// `team-harness` for each.
// Starting a process takes half a second, and a full test run has hundreds of commands. The command line itself
// (parameters, errors, exit codes) is covered by scenarios that use th().
import { accessCommand, openState } from '../../src/brain/index.ts';

const [dataDir = '', list = '[]'] = process.argv.slice(2);
const state = openState(dataDir);
for (const words of JSON.parse(list) as string[][]) {
  const said = await accessCommand(state, words, { yes: true }).catch((e: Error) => {
    throw new Error(`${words.join(' ')}: ${e.message}`);
  });
  if (said === undefined) throw new Error(`unknown command ${words.join(' ')}`);
}
process.exit(0);
