// The agent's `th-repo` command (D-127): takes one repository out of the service's mirror into the working directory, or
// searches all of them where they are, and tells the service which it used, so that it updates them afterwards. It runs as the agent, never in the service: the agent can change the working
// directory, so git run there by the service could be made to run the agent's commands outside the sandbox. The list in
// it only saves typing; what can be read is decided by which mirrors the sandbox shows (INV-06).
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionRepo } from '../contracts/index.ts';
import { writeFile } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';

export const REPO_COMMAND = 'th-repo';

/** Written into the script as data: one repository per line, fields separated by tabs. */
const rowOf = (r: SessionRepo) => [r.dir, r.ref.name, r.mirror, r.url, r.ref.system].join('\t');
const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

const script = (ws: string, repos: SessionRepo[]) => `#!/bin/sh
# Repositories of the team. Usage: th-repo open <name>... | th-repo search [git grep options] <pattern> [-- <paths>] | th-repo sync [<name>...]
ws=${quoted(ws)}
tab=$(printf '\\t')
nl='
'
list() {
  cat <<'TEAM_HARNESS_REPOS'
${repos.map(rowOf).join('\n')}
TEAM_HARNESS_REPOS
}
usage() {
  echo "Usage: th-repo open <name>... | th-repo search [git grep options] <pattern> [-- <paths>] | th-repo sync [<name>...]. The names are in $ws/projects/README.md" >&2
  exit 2
}

# Sets dir, name, mirror, url and system.
find_one() {
  want=\${1%/}
  while IFS="$tab" read -r dir name mirror url system; do
    case "$want" in "$dir" | "\${dir#projects/}" | "$name") return 0 ;; esac
  done <<ALL
$(list)
ALL
  echo "$want is not among the repositories this chat can read; see $ws/projects/README.md" >&2
  return 1
}

# A project the service keeps is its own mirror and is never behind.
kept_here() { case "$url" in team-harness://*) return 0 ;; esac; return 1; }

# All that have a remote, one per line, as the service knows them.
remote_ones() {
  list | while IFS="$tab" read -r dir name mirror url system; do kept_here || echo "$system/$name"; done
}

# Sends "used" or "sync" and the repositories, one per line; prints the answer and then the status code. The proxy is
# only for this request, which tells the service which turn it is.
tell() (
  [ -z "$TH_PROXY" ] || export http_proxy="$TH_PROXY" no_proxy= NO_PROXY=
  how=$1 wait=$3 IFS=$nl
  set -f
  set -- $2
  printf '%s\\0' "$(($# + 1))" "$how" "$@" |
    curl -sS -m "$wait" -X POST -H 'content-type: application/octet-stream' --data-binary @- -w '\\n%{http_code}' "$TH_TOOLS_URL/repos"
)
# The service answers at once and updates afterwards. If it cannot be told, the command still did its work.
used() { [ -z "$1" ] || tell used "$1" 3 >/dev/null 2>&1; }

synced_at() { at=0; [ ! -r "$1/last-sync" ] || read -r at < "$1/last-sync"; }
ago() {
  s=$(($(date +%s) - $1))
  if [ "$1" = 0 ]; then echo 'at an unknown time'
  elif [ "$s" -lt 120 ]; then echo 'less than 2 minutes ago'
  elif [ "$s" -lt 7200 ]; then echo "$((s / 60)) minutes ago"
  elif [ "$s" -lt 172800 ]; then echo "$((s / 3600)) hours ago"
  else echo "$((s / 86400)) days ago"; fi
}

take_out() {
  find_one "$1" || return 1
  kept_here || opened="$opened$system/$name$nl"
  if [ -e "$ws/$dir" ]; then
    echo "$dir is already there and was not changed" >&2
    return 0
  fi
  git clone -q --shared "$mirror" "$ws/$dir" && git -C "$ws/$dir" remote set-url origin "$url" || return 1
  if ! kept_here && ! git -C "$ws/$dir" pull -q --ff-only; then
    synced_at "$mirror"
    echo "Could not get the latest code of $dir, so it is as of the last sync, $(ago "$at"). Run git pull there to try again" >&2
  fi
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
  found=1 oldest= since=
  while IFS="$tab" read -r dir name mirror url system; do
    git --git-dir="$mirror" rev-parse -q --verify HEAD >/dev/null 2>&1 || continue
    out=$(git --git-dir="$mirror" grep -I -n --no-color "$@" </dev/null)
    case $? in
      0) found=0; printf '%s\\n' "$out" | sed "s|^HEAD:|$dir/|" ;;
      1) ;;
      *) return 2 ;;
    esac
    kept_here && continue
    synced_at "$mirror"
    if [ -z "$oldest" ] || [ "$at" -lt "$since" ]; then oldest=$dir since=$at; fi
  done <<ALL
$(list)
ALL
  [ "$found" = 0 ] || echo "Nothing found" >&2
  [ -z "$oldest" ] ||
    echo "Last sync: $(ago "$since") for $oldest, the oldest of these. If you need newer code, run th-repo sync [<name>...] and search again" >&2
  used "$(remote_ones)"
  return "$found"
}

sync() {
  names= bad=0
  [ $# -gt 0 ] || names=$(remote_ones)
  for one; do
    if ! find_one "$one"; then bad=1
    elif kept_here; then echo "$dir is kept on this machine and is always the latest" >&2
    else names="$names$system/$name$nl"; fi
  done
  [ -n "$names" ] || return "$bad"
  said=$(tell sync "$names" 600) || return 1
  code=\${said##*$nl} said=\${said%$nl*}
  printf '%s\\n' "\${said%$nl}" >&2
  [ "$code" = 200 ] || return 1
  return "$bad"
}

[ $# -gt 0 ] || usage
does=$1
shift
case "$does" in
  open)
    [ $# -gt 0 ] || usage
    bad=0 opened=
    for one; do take_out "$one" || bad=1; done
    used "$opened"
    exit "$bad" ;;
  search) search "$@" ;;
  sync) sync "$@" ;;
  *) usage ;;
esac
`;

/** Written again every turn, so the list follows what the group can read now. Without repositories there is none. */
export function placeRepoCommand(p: Pick<SessionPaths, 'bin' | 'ws'>, repos: SessionRepo[] = []) {
  if (repos.length) writeFile(p.bin, REPO_COMMAND, script(p.ws, repos), true);
  else rmSync(join(p.bin, REPO_COMMAND), { force: true });
}
