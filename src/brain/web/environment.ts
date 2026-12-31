// Says at the top of the page that the shared environment is being built, and refreshes when it is done. The service
// builds it; this reads the state it records (executor/snapshots.ts).
import { snapshotState } from '../../executor/index.ts';
import { tr } from '../../lang/index.ts';
import type { Part, Web } from './context.ts';
import { type Html, when } from './html.ts';
import { backTo } from './repair.ts';
import { poll, working } from './ui.ts';

function progress(w: Web): Html | false {
  const { building, current } = snapshotState(w.state.dataDir);
  if (!building) return false;
  const meanwhile = current
    ? tr`threads go on using the previous environment`
    : tr`threads use the tools installed on this machine`;
  return working(
    tr`Building the shared environment (started at ${when(building.at)}), which usually takes a few minutes. Until then ${meanwhile}.`,
  );
}

export function buildingBox(w: Web, from: string): Html | false {
  const now = progress(w);
  return now && poll(`building?from=${encodeURIComponent(from)}`, now, 3000);
}

/** Goes back to the same page when it is done, which then shows the new result. */
export const building: Part = (w, { q }) => progress(w) || { go: backTo(q) };
