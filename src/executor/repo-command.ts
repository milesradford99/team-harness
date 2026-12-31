// The agent's `th-repo` command (D-127): takes one repository out of the service's mirror into the working directory, or
// searches all of them where they are. It runs as the agent, never in the service: the agent can change the working
// directory, so git run there by the service could be made to run the agent's commands outside the sandbox. The list in
// it only saves typing; what can be read is decided by which mirrors the sandbox shows (INV-06).
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRepo } from '../contracts/index.ts';
import { writeFile } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';

export const REPO_COMMAND = 'th-repo';

/** Written into the script as data: one repository per line, fields separated by tabs. */
const rowOf = (r: SessionRepo) => [r.dir, r.ref.name, r.mirror, r.url].join('\t');
const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

const script = (ws: string, repos: SessionRepo[]) => `#!/bin/sh
# Repositories of the team. Usage: th-repo open <name>... | th-repo search [git grep options] <pattern> [-- <paths>]
ws=${quoted(ws)}
tab=$(printf '\\t')
list() {
  cat <<'TEAM_HARNESS_REPOS'
${repos.map(rowOf).join('\n')}
TEAM_HARNESS_REPOS
}
usage() {
  echo "Usage: th-repo open <name>... | th-repo search [git grep options] <pattern> [-- <paths>]. The names are in $ws/projects/README.md" >&2
  exit 2
}

take_out() {
  want=\${1%/}
  row=$(list | while IFS="$tab" read -r dir name mirror url; do
    case "$want" in "$dir" | "\${dir#projects/}" | "$name") printf '%s\\t%s\\t%s\\n' "$dir" "$mirror" "$url"; break ;; esac
  done)
  if [ -z "$row" ]; then
    echo "$want is not among the repositories this chat can read; see $ws/projects/README.md" >&2
    return 1
  fi
  IFS="$tab" read -r dir mirror url <<ROW
$row
ROW
  if [ -e "$ws/$dir" ]; then
    echo "$dir is already there and was not changed" >&2
    return 0
  fi
  git clone -q --shared "$mirror" "$ws/$dir" && git -C "$ws/$dir" remote set-url origin "$url" || return 1
  # A project the service keeps is its own mirror. For others the mirror can be a few minutes behind.
  case "$url" in team-harness://*) ;; *)
    git -C "$ws/$dir" pull -q --ff-only ||
      echo "Could not get the latest code of $dir, so it can be a few minutes old. Run git pull there to try again" >&2 ;;
  esac
  echo "$dir is ready" >&2
}

search() {
  [ $# -gt 0 ] || usage
  # What to search goes after the pattern and before the paths.
  n=$# split=
  for a; do
    if [ "$a" = -- ] && [ -z "$split" ]; then set -- "$@" HEAD; split=yes; fi
    set -- "$@" "$a"
  done
  shift "$n"
  [ -n "$split" ] || set -- "$@" HEAD
  found=1
  while IFS="$tab" read -r dir name mirror url; do
    git --git-dir="$mirror" rev-parse -q --verify HEAD >/dev/null 2>&1 || continue
    out=$(git --git-dir="$mirror" grep -I -n --no-color "$@" </dev/null)
    case $? in
      0) found=0; printf '%s\\n' "$out" | sed "s|^HEAD:|$dir/|" ;;
      1) ;;
      *) return 2 ;;
    esac
  done <<ALL
$(list)
ALL
  [ "$found" = 0 ] || echo "Nothing found" >&2
  return "$found"
}

[ $# -gt 0 ] || usage
does=$1
shift
case "$does" in
  open)
    [ $# -gt 0 ] || usage
    bad=0
    for one; do take_out "$one" || bad=1; done
    exit "$bad" ;;
  search) search "$@" ;;
  *) usage ;;
esac
`;

/** Written again every turn, so the list follows what the group can read now. Without repositories there is none. */
export function placeRepoCommand(p: Pick<SessionPaths, 'bin' | 'ws'>, repos: SessionRepo[] = []) {
  if (repos.length) writeFile(p.bin, REPO_COMMAND, script(p.ws, repos), true);
  else rmSync(join(p.bin, REPO_COMMAND), { force: true });
}
