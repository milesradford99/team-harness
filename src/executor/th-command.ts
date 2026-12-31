// The agent's `th` command (D-79): passes its arguments to the service unchanged and writes the result to standard
// output. The service writes bin/ in the session directory and the agent cannot change it. Changing it would not help
// either: the service decides what is allowed, and this only saves writing requests by hand.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../lang/index.ts';
import { writeFile } from './safe-fs.ts';
import type { SessionPaths } from './session-dir.ts';

/** Same as MAX_ATTACHED in src/tools/attached.ts; checked here first to avoid sending it for nothing. */
const MAX_FILES = 20 * 1024 * 1024;

/**
 * Arguments may contain newlines and quotes, so each is followed by a null byte; one written as - is replaced with
 * standard input. In official command lines, only a - that follows an --option is replaced: on its own it has a meaning
 * of its own, for example aws s3 cp s3://… - writes to standard output. Workspace files named in arguments follow after
 * them, so they work as if run locally. They are read inside the sandbox, so only files the agent itself can read are
 * included.
 */
const SCRIPT = `#!/bin/sh
# Server-side tools of Team Harness. Usage: th list | th search <words> | th help <tool> | th <tool> <action> --<option> <value>
# In direct mode only this command goes through the splitter, so that the service knows which turn it is; the proxy settings of other commands stay as they are.
[ -z "$TH_PROXY" ] || export http_proxy="$TH_PROXY" no_proxy= NO_PROXY=
d=$(mktemp -d "\${TMPDIR:-/tmp}/th.XXXXXX") || exit 1
trap 'rm -rf "$d"' EXIT
{
  printf '%s\\0' "$#"
  flag=
  for a in "$@"; do
    if [ "$a" = - ] && [ -n "$flag\${TH_CLI-yes}" ]; then cat; else printf %s "$a"; fi
    printf '\\0'
    case "$a" in --*) flag=yes ;; *) flag= ;; esac
  done
} > "$d/in"
all=0
for a in "$@"; do
  last=
  for f in "$a" "\${a#*=}"; do
    f=\${f#file://}; f=\${f#fileb://}; f=\${f#./}
    case "$f" in -*|/*|.*|*/.*|"$last") continue ;; esac
    last=$f
    [ -f "$f" ] || continue
    all=$((all + $(wc -c < "$f")))
    if [ "$all" -gt ${MAX_FILES} ]; then echo "${tr`The files in the command are larger than 20 MB in total`}" >&2; exit 1; fi
    printf '%s\\0' "$f" >> "$d/in"
    base64 < "$f" >> "$d/in" || exit 1
    printf '\\0' >> "$d/in"
  done
done
code=$(curl -sS -X POST -H 'content-type: application/octet-stream' --data-binary "@$d/in" -o "$d/out" -w '%{http_code}' "$TH_TOOLS_URL/th") || exit 1
if [ "$code" = 200 ]; then cat "$d/out"; else cat "$d/out" >&2; exit 1; fi
`;

/**
 * commands: names shared with official command lines → the tool behind them. Written again every turn, so disabled ones
 * disappear.
 */
export function placeCommands(p: SessionPaths, commands: Record<string, string> = {}) {
  writeFile(p.bin, 'th', SCRIPT, true);
  for (const old of readdirSync(p.bin)) {
    if (old !== 'th' && !Object.hasOwn(commands, old)) rmSync(join(p.bin, old), { force: true });
  }
  for (const [name, tool] of Object.entries(commands))
    writeFile(p.bin, name, `#!/bin/sh\nTH_CLI= exec "$(dirname "$0")/th" ${tool} "$@"\n`, true);
}
