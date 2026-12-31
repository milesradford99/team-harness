// The installation script run on a computer the first time (D-85): prepares Node.js, fetches the connector and hands
// over to it for pairing. sh for macOS and Linux, PowerShell for Windows.
// There are no secrets in the script, only the token for this one pairing. The command carries the fingerprint of the
// service's public key, so it fails right away on any other machine.
// The texts end up in quotes of shells: no quotes, semicolons, parentheses or dollar signs in OLD and STALE, no single
// quotes in the others.

import { tr } from '../lang/index.ts';
import { NODE, NODE_VERSION, type Platform } from './connector/pins.ts';

export interface Invite {
  host: string;
  /** The port for pairing. */
  port: number;
  code: string;
  /** The fingerprint of the public key in the service's certificate. */
  pin: string;
}

const base = ({ host, port, code }: Invite) => `https://${host.includes(':') ? `[${host}]` : host}:${port}/${code}`;
const NODE_SOURCES = ['https://nodejs.org/dist', 'https://registry.npmmirror.com/-/binary/node'];

const OLD = tr`This command cannot be used any more. Connecting with the saved pairing.`;
const STALE = tr`This command is no longer valid or the service cannot be reached. Go back to Feishu and get a new one.`;

/** The two commands for the owner. curl.exe comes with Windows. */
export function commands(i: Invite): { unix: string; windows: string } {
  // The service is on the internal network and is not reached through the proxy set on the computer.
  const get = `-fsSk --noproxy "*" --pinnedpubkey "sha256//${i.pin}"`;
  // The command works only once. If the computer is already paired and it is used to connect again, opens the saved
  // pairing instead of leaving nothing but an error of curl.
  const again = `D=~/.team-harness-computer; [ -f "$D/pairing.json" ] && echo ${OLD} && exec "$D/connect.command"; echo ${STALE}`;
  return {
    unix: `sh -c "$(curl ${get.replaceAll('"', "'")} ${base(i)}/sh || echo '${again}')"`,
    windows: `curl.exe ${get} ${base(i)}/ps1 -o "$env:TEMP\\team-harness.ps1"; powershell -ExecutionPolicy Bypass -File "$env:TEMP\\team-harness.ps1"`,
  };
}

const NODE_LIST = (os: string) =>
  Object.entries(NODE)
    .filter(([p]) => p.startsWith(os))
    .map(([p, sha]) => [p as Platform, sha] as const);

export function unixScript(i: Invite): string {
  const cases = [...NODE_LIST('darwin'), ...NODE_LIST('linux')].map(([p, sha]) => `  ${p}) SHA=${sha} ;;`);
  return `#!/bin/sh
# Team Harness: connects this computer to the agents of the team. All files are in ~/.team-harness-computer; delete it to uninstall.
set -eu
ROOT="$HOME/.team-harness-computer"
URL='${base(i)}'
PIN='sha256//${i.pin}'
case "$(uname -s)" in Darwin) OS=darwin ;; Linux) OS=linux ;; *) echo '${tr`Only macOS, Windows and Linux are supported.`}'; exit 1 ;; esac
case "$(uname -m)" in arm64|aarch64) CPU=arm64 ;; x86_64|amd64) CPU=x64 ;; *) echo '${tr`The processor of this computer is not supported.`}'; exit 1 ;; esac
# A terminal opened in Rosetta reports x86_64.
if [ "$OS" = darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then CPU=arm64; fi
case "$OS-$CPU" in
${cases.join('\n')}
esac
mkdir -p "$ROOT"
chmod 700 "$ROOT"
NAME="node-v${NODE_VERSION}-$OS-$CPU"
if [ ! -x "$ROOT/$NAME/bin/node" ]; then
  echo '${tr`Downloading the runtime (about 50 MB)`}'
  for FROM in ${NODE_SOURCES.join(' ')}; do
    curl -fL --progress-bar --connect-timeout 15 "$FROM/v${NODE_VERSION}/$NAME.tar.gz" -o "$ROOT/node.tar.gz" && break
  done
  if command -v shasum >/dev/null; then GOT=$(shasum -a 256 "$ROOT/node.tar.gz"); else GOT=$(sha256sum "$ROOT/node.tar.gz"); fi
  if [ "\${GOT%% *}" != "$SHA" ]; then echo '${tr`Cannot download the runtime: the content did not match its checksum. Check the network and try again.`}'; exit 1; fi
  tar -xzf "$ROOT/node.tar.gz" -C "$ROOT"
  rm -f "$ROOT/node.tar.gz"
fi
curl -fsSk --noproxy '*' --pinnedpubkey "$PIN" "$URL/program" -o "$ROOT/program.json"
"$ROOT/$NAME/bin/node" -e '${UNPACK}' "$ROOT"
# Exit code 75: the connector has a new version, start it again.
cat > "$ROOT/connect.command" <<END
#!/bin/sh
export NODE_USE_ENV_PROXY=1
while :; do
  "$ROOT/$NAME/bin/node" --disable-warning=ExperimentalWarning --disable-warning=UNDICI-EHPA "$ROOT/program/start.mjs" "\\$@" && break
  [ \\$? -eq 75 ] || break
  set --
done
END
chmod 700 "$ROOT/connect.command"
if [ "$OS" = darwin ]; then ln -sf "$ROOT/connect.command" "$HOME/Desktop/Team Harness.command" 2>/dev/null || true; fi
exec "$ROOT/connect.command" pair "$URL" "$PIN"
`;
}

/** Unpacks program.json into program/. Used inside single quotes, so it must not contain any. */
const UNPACK = [
  'const fs=require("node:fs"),path=require("node:path"),root=process.argv[1]',
  'const all=JSON.parse(fs.readFileSync(path.join(root,"program.json"),"utf8")),to=path.join(root,"program")',
  'fs.rmSync(to,{recursive:true,force:true})',
  'for(const f of Object.keys(all)){const p=path.join(to,f);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,all[f])}',
  'fs.rmSync(path.join(root,"program.json"))',
].join(';');

export function windowsScript(i: Invite): string {
  const cases = NODE_LIST('win32').map(([p, sha]) => `  '${p.slice('win32-'.length)}' = '${sha}'`);
  // PowerShell 5.1 reads files without a BOM in the encoding of the system, which garbles anything but English.
  return `\uFEFF# Team Harness: connects this computer to the agents of the team. All files are in %USERPROFILE%\\.team-harness-computer; delete it to uninstall.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = Join-Path $env:USERPROFILE '.team-harness-computer'
$url = '${base(i)}'
$pin = 'sha256//${i.pin}'
$cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
$sums = @{
${cases.join('\n')}
}
New-Item -ItemType Directory -Force $root | Out-Null
$name = "node-v${NODE_VERSION}-win-$cpu"
$node = Join-Path $root "$name\\node.exe"
if (-not (Test-Path $node)) {
  Write-Host '${tr`Downloading the runtime (about 35 MB)`}'
  $zip = Join-Path $root 'node.zip'
  foreach ($from in ${NODE_SOURCES.map((s) => `'${s}'`).join(', ')}) {
    curl.exe -fL --progress-bar --connect-timeout 15 "$from/v${NODE_VERSION}/$name.zip" -o $zip
    if ($LASTEXITCODE -eq 0) { break }
  }
  if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne $sums[$cpu]) {
    Write-Host '${tr`Cannot download the runtime: the content did not match its checksum. Check the network and try again.`}'
    exit 1
  }
  Expand-Archive -Force $zip $root
  Remove-Item $zip
}
curl.exe -fsSk --noproxy '*' --pinnedpubkey $pin "$url/program" -o (Join-Path $root 'program.json')
$start = Join-Path $root 'connect.cmd'
if ($LASTEXITCODE -ne 0) {
  if (Test-Path (Join-Path $root 'pairing.json')) { Write-Host '${OLD}'; & $start; exit }
  Write-Host '${STALE}'
  exit 1
}
$unpack = Join-Path $root 'unpack.cjs'
[IO.File]::WriteAllText($unpack, '${UNPACK.replace('process.argv[1]', 'process.argv[2]')}')
& $node $unpack $root
Remove-Item $unpack
# In .cmd files set changes errorlevel, so it is saved first. Exit code 75: the connector has a new version, start it again.
[IO.File]::WriteAllText($start, @"
@echo off
chcp 65001 >nul
title Team Harness
set NODE_USE_ENV_PROXY=1
set TODO=%*
:again
"%~dp0$name\\node.exe" --disable-warning=ExperimentalWarning --disable-warning=UNDICI-EHPA "%~dp0program\\start.mjs" %TODO%
set CODE=%errorlevel%
set TODO=
if %CODE%==75 goto again
if not "%1"=="pair" pause
"@.Replace("\`n", "\`r\`n").Replace("\`r\`r", "\`r"))
$link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Team Harness.lnk'))
$link.TargetPath = $start
$link.Save()
& $start pair $url $pin
`;
}
