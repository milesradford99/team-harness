// The time zone of the service (D-129). Everything that writes or reads a local time goes by the TZ of its process, so
// setting that one variable is enough, and the programs started from here inherit it. Node applies a change at once, so
// nothing has to restart.

/** What TZ was before any of this, kept across handing over to another process (run.ts), which starts with ours. */
const MACHINE = 'TH_MACHINE_TZ';

function setTz(zone: string | undefined) {
  if (zone) process.env.TZ = zone;
  else delete process.env.TZ;
}

process.env[MACHINE] ??= process.env.TZ ?? '';
setTz(process.env[MACHINE]);
export const machineZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

let chosen: string | undefined;
/** The one chosen in the settings; undefined if it follows the machine. */
export const chosenZone = () => chosen;

/** From now on this process uses the zone in the settings; without one, that of the machine. */
export function useZone(zone: string | undefined) {
  chosen = zone;
  setTz(zone ?? process.env[MACHINE]);
}
