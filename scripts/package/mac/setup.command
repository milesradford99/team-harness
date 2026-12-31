#!/bin/bash
# Runs in a Terminal window once the package has been put into ~/.team-harness-vm/package, and installs everything.
main() {
  cd "$(dirname "$0")" || exit 1
  TH_HOST_PACKAGE="$PWD"
  TEAM_HARNESS_LANGUAGE="$(cat language)"
  export TH_HOST_PACKAGE TEAM_HARNESS_LANGUAGE
  clear
  if ! ./source/install.sh --no-start; then
    if [ "${TEAM_HARNESS_LANGUAGE}" = zh ]; then
      printf '\n安装未完成。处理上面的问题后，重新打开安装包，会从这里继续。\n'
    else
      printf '\nThe installation was not completed. Solve the problem above, then open the installer again to go on from here.\n'
    fi
    exit 1
  fi
  cd "${HOME}" && rm -rf "${TH_HOST_PACKAGE}"
  unset TH_HOST_PACKAGE
  exec "${HOME}/.local/bin/team-harness"
}
# As a function, because this file is deleted while it runs.
main
