// The programs of a Mac that the program around the virtual machine uses (D-122): "in the virtual machine" means on this
// machine, as the account the tests run as. Everything called is written to the file calls.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, NODE_ARGS } from './brain.ts';

/** Puts them into dir/bin; root is the directory of the program outside, dataDir that of the service. */
export function fakeMac(dir: string, root: string, dataDir: string) {
  for (const d of ['bin', 'inside']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'calls'), '');
  const program = (name: string, text: string) => {
    writeFileSync(join(dir, 'bin', name), `#!/bin/bash\n${text}\n`);
    chmodSync(join(dir, 'bin', name), 0o755);
  };
  // The virtual machine exists unless there is a file named none, and runs if there is one named on.
  program(
    'limactl',
    `D='${dir}'; echo "$*" >> $D/calls
way() { (: < "/dev/tcp/127.0.0.1/$TH_HOST_PROXY_PORT") 2>/dev/null && echo "way $1" >> $D/calls; } # can the virtual machine reach the network
case $1 in
  list) [ -e $D/none ] || echo "{\\"name\\":\\"th\\",\\"status\\":\\"$([ -e $D/on ] && echo Running || echo Stopped)\\"}";;
  start) way up; sleep 1; [ ! -e $D/broken ] || { rm -f $D/none; echo interrupted >&2; exit 1; }; rm -f $D/none; touch $D/on; sleep 60 &;; # as Lima's own programs, which keep the output open
  stop) rm -f $D/on;;
  delete) rm -f $D/on; touch $D/none;;
  shell) shift 6 # shell --tty= --workdir / th sudo
    case $1 in
      systemctl) pkill -f "outside --data-dir ${dataDir}"; rm -f $D/on;;
      bash) cat > $D/inside/prepared;;
      /usr/local/sbin/team-harness-outside) read -r j; read -r a; read -r b; read -r p; echo "$j" > $D/inside/outside.json; echo "$a|$b|$p" > $D/inside/fence;;
      -iu) shift 2; cd $D/inside
        set -- "\${@//\\/home\\/team-harness/$D/inside}"
        # Installing in there is what test/scenarios/update.test.ts does; here it only matters what arrived.
        if [[ "$*" == *install.sh* ]]; then way inside; find "$(dirname "$4")" -maxdepth 2 -printf '%P\\n' > $D/arrived; exit; fi
        [ "$2" = backup ] || exec "$@"
        "$@" | sed "s#$D/inside#/home/team-harness#"; exit \${PIPESTATUS[0]};;
    esac;;
esac`,
  );
  program(
    'team-harness',
    `case $1 in wait) exec sleep 60;; doctor) exit;; esac\nexec '${process.execPath}' ${NODE_ARGS.join(' ')} '${CLI}' "$@" --data-dir '${dataDir}'`,
  );
  program('scutil', `cat ${dir}/proxy 2>/dev/null`);
  // -F config -o … -N -L <address>:<port>:127.0.0.1:<port> name
  program(
    'ssh',
    `while [ "$1" != -L ]; do shift; done; IFS=: read -r a p _ q <<< "$2"\nexec socat "TCP-LISTEN:$p,bind=$a,reuseaddr,fork" "TCP:127.0.0.1:$q"`,
  );
  // Two virtual machines run on this Mac, and the second one is ours.
  const vm = '/System/x/com.apple.Virtualization.VirtualMachine';
  program('ps', `printf '    1 /sbin/launchd\\n   70 ${vm}\\n  900 ${vm}\\n'`);
  program('lsof', `[ "$*" = "-a -t -p 70,900 +d ${root}/vm/th" ] && echo 900; exit 1`);
  program('top', `[ "$4" = 900 ] && printf 'MEM\\n%s\\n' "$(cat ${dir}/memory)"`);
  writeFileSync(join(dir, 'memory'), '988M');
  return program;
}
