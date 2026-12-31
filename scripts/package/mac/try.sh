#!/bin/bash
# Installs the package for Apple chips on a build machine (.github/workflows/package.yml) and looks at what it leaves.
# Virtual machines cannot run there, so install.sh is expected to stop because of that.
set -euo pipefail
root="${HOME}/.team-harness-vm"
source="${root}/package/source"
daemon=/Library/LaunchDaemons/com.team-harness.vm.plist
fail() { echo "✗ $1" >&2; exit 1; }

echo "Virtual machines: $(sysctl -n kern.hv_support 2>/dev/null || echo unknown)"
if sudo installer -pkg "${1/-mac-apple/-mac-intel}" -target / 2>&1; then fail "the package for Intel can be installed here"; fi
[ ! -e "${root}" ] || fail "the package for Intel has left something"

sudo installer -pkg "$1" -target / -verboseR || { sudo tail -n 60 /var/log/install.log; exit 1; }
[ ! -e "/Library/Application Support/Team Harness" ] || fail "the files are still in the shared place"
[ "$(stat -f %Su "${root}/package/from")" = "$(id -un)" ] || fail "the files belong to someone else"
[ -x "/Applications/Team Harness.app/Contents/MacOS/team-harness" ] || fail "the app is missing"
[ -z "$(git -C "${source}" status --porcelain)" ] || fail "the source has changed on the way"
[ "$(git -C "${source}" rev-parse HEAD)" = "$(git rev-parse HEAD)" ] || fail "it is another commit"

# What starts with the computer has to be what install.ts expects, or it asks for the password a second time.
cp -R "${root}/package/node" "${root}/node"
TEAM_HARNESS_LANGUAGE="$(cat "${root}/package/language")" "${root}/node/bin/node" --input-type=module -e '
const { plist } = await import(process.argv[1]);
process.stdout.write(plist());' "file://${source}/src/host/system.ts" | diff - "${daemon}" || fail "it starts something else"
[ "$(stat -f %Su:%Sg:%Lp "${daemon}")" = root:wheel:644 ] || fail "others can change what starts with the computer"

said="$(TERM=dumb "${root}/package/setup.command" 2>&1)" && fail "it should not have been installed"
echo "${said}"
grep -qE "cannot run virtual machines|无法运行虚拟机" <<<"${said}" || fail "it stopped for another reason"
echo "✓ as expected"
