#!/bin/bash
# Installs the package for this kind of Mac on a machine of GitHub, as a person would, and looks at what it leaves.
# Those with an Apple chip (package.yml) cannot run virtual machines, so install.sh is expected to stop because of that.
# Those with an Intel processor (weekly.yml) can, so there it goes on to the setup wizard and restarts the virtual machine.
#   scripts/package/mac/try.sh <package>   the one for the other kind has to be next to it
set -euo pipefail
root="${HOME}/.team-harness-vm"
source="${root}/package/source"
daemon=/Library/LaunchDaemons/com.team-harness.vm.plist
fail() { echo "✗ $1" >&2; exit 1; }

virtual="$(sysctl -n kern.hv_support 2>/dev/null || echo unknown)"
echo "Virtual machines: ${virtual}"
if [ "$(uname -m)" = arm64 ]; then other="${1/-mac-apple/-mac-intel}"; else other="${1/-mac-intel/-mac-apple}"; fi
[ "${other}" != "$1" ] && [ -f "${other}" ] || fail "this needs the package for this kind of Mac, with the other one next to it"
if sudo installer -pkg "${other}" -target / 2>&1; then fail "the package for the other kind can be installed here"; fi
[ ! -e "${root}" ] || fail "the package for the other kind has left something"

sudo installer -pkg "$1" -target / -verboseR || { sudo tail -n 60 /var/log/install.log; exit 1; }
[ ! -e "/Library/Application Support/Team Harness" ] || fail "the files are still in the shared place"
[ "$(stat -f %Su "${root}/package/from")" = "$(id -un)" ] || fail "the files belong to someone else"
[ -x "/Applications/Team Harness.app/Contents/MacOS/team-harness" ] || fail "the app is missing"
[ "$(git -C "${source}" rev-parse HEAD)" = "$(git rev-parse HEAD)" ] || fail "it is another commit"
[ -z "$(git -C "${source}" status --porcelain)" ] || fail "the source has changed on the way"

# What starts with the computer has to be what install.ts expects, or it asks for the password a second time. The window
# that the package has opened puts Node.js in its place, unless it stops before that.
if [ "${virtual}" = 1 ]; then
  for _ in {1..60}; do [ ! -x "${root}/node/bin/node" ] || break; sleep 1; done
else
  cp -R "${root}/package/node" "${root}/node"
fi
TEAM_HARNESS_LANGUAGE="$(cat "${root}/package/language")" "${root}/node/bin/node" --input-type=module -e '
const { plist } = await import(process.argv[1]);
process.stdout.write(plist());' "file://${source}/src/host/system.ts" | diff - "${daemon}" || fail "it starts something else"
[ "$(stat -f %Su:%Sg:%Lp "${daemon}")" = root:wheel:644 ] || fail "others can change what starts with the computer"

if [ "${virtual}" != 1 ]; then
  said="$(TERM=dumb "${root}/package/setup.command" 2>&1)" && fail "it should not have been installed"
  echo "${said}"
  grep -qE "cannot run virtual machines|无法运行虚拟机" <<<"${said}" || fail "it stopped for another reason"
  echo "✓ as expected"
  exit 0
fi

# The package has opened a Terminal window that installs everything and ends with the setup wizard. The files of the
# package are gone when it gets there.
wizard() { [ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:17788/)" != 000 ]; }
for _ in {1..200}; do
  if [ ! -e "${root}/package" ] && wizard; then break; fi
  sleep 10
done
[ ! -e "${root}/package" ] || { tail -n 50 "${root}/host.log"; fail "the installation did not come to its end"; }
wizard || fail "the setup wizard did not open"
echo "The setup wizard is open"
command="${HOME}/.local/bin/team-harness"
answers() { "${command}" vm | tee /dev/stderr | grep -qE "Service: answers|服务：有响应"; }
answers || fail "the service does not answer"
"${command}" vm stop
"${command}" vm start
answers || fail "the service does not answer after a restart"
echo "✓ installed, and it came back after a restart"
