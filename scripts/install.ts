// Used by install.sh: installs this source as one version (src/config/install.ts). The argument is where to install.
import { installFrom } from '../src/config/install.ts';
import { ROOT } from './governance/lib.ts';

const [prefix] = process.argv.slice(2);
if (!prefix) throw new Error('Usage: node scripts/install.ts <where to install>');
await installFrom(ROOT.replace(/\/$/, ''), prefix);
