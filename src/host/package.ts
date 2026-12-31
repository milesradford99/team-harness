// What differs when it was installed from a package for Mac or Windows (scripts/package.ts), not from a clone.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The directory with what the package has brought; only set while installing from one. */
export const PACKAGE = process.env.TH_HOST_PACKAGE || undefined;

/** The address of the repository on GitHub, where updates come from. */
export const origin = (dir: string) => readFileSync(join(dir, 'from'), 'utf8').trim();

/** What it adds to the programs of a Mac. Only tests set the variable. */
export const APP = join(process.env.TH_HOST_APPS ?? '/Applications', 'Team Harness.app');

/** What it adds to the start menu of Windows. */
export const SHORTCUT = join(process.env.APPDATA ?? '', 'Microsoft\\Windows\\Start Menu\\Programs\\Team Harness.lnk');
