#!/usr/bin/env bash
# Installs Team Harness from source: prepares Node.js, packages the program, installs the command line tool, adds missing
# system dependencies and then opens the setup wizard. Running it again upgrades.
# On a Mac, all of that happens in a Linux virtual machine, which src/host/install.ts creates; Node.js is needed outside
# for that. Works with the bash 3.2 of macOS.
set -euo pipefail

# Same as engines in package.json: 22 from 22.21, 24 from 24.14, and 26 or later. 23 and 25 are no longer maintained.
NODE_OK="a>=26||(a===24&&b>=14)||(a===22&&b>=21)"
NODE_LINE="v24"
# If the system has no suitable Node.js, the official build is downloaded to this place, only for Team Harness
# (src/config/install.ts knows it).
NODE_HOME="${HOME}/.local/share/team-harness/node"
START=1
PREFIX=""
OS="$(uname -s)"
# The directory of the program outside the virtual machine (src/host/home.ts). It uses its own Node.js, because it starts
# with the computer: one from a version manager may be gone some day.
HOST_HOME="${TH_HOST_ROOT:-${HOME}/.team-harness-vm}"
[ "${OS}" != Darwin ] || NODE_HOME="${HOST_HOME}/node"

# The language of the system unless told otherwise. What is started from here uses the same one, until the configuration
# says something else.
said_locale="${TEAM_HARNESS_LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}"
case "${said_locale}" in zh*) TEAM_HARNESS_LANGUAGE=zh ;; *) TEAM_HARNESS_LANGUAGE=en ;; esac
export TEAM_HARNESS_LANGUAGE
# t <English> <Chinese>
t() { if [ "${TEAM_HARNESS_LANGUAGE}" = zh ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

usage() {
  t "Install or upgrade Team Harness

Usage:
  ./install.sh [options]

Options:
  --prefix <dir>    where to install; the global directory of npm by default, or ~/.local
                    if that is not writable and on a Mac
  --no-start        only install, do not open the setup wizard
  -h, --help        show this help
" "安装或升级 Team Harness

用法：
  ./install.sh [选项]

选项：
  --prefix <目录>   安装位置，默认使用 npm 的全局目录，无写入权限时和在 Mac 上使用 ~/.local
  --no-start        仅安装，不打开安装向导
  -h, --help        显示帮助
"
}

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  BOLD=$'\033[1m' GREEN=$'\033[32m' RED=$'\033[31m' YELLOW=$'\033[33m' RESET=$'\033[0m'
else
  BOLD="" GREEN="" RED="" YELLOW="" RESET=""
fi
step() { printf '%s\n' "${BOLD}$1${RESET}"; }
ok() { printf '  %s %s\n' "${GREEN}✓${RESET}" "$1"; }
warn() { printf '  %s %s\n' "${YELLOW}!${RESET}" "$1"; }
fail() {
  printf '  %s %s\n' "${RED}✗${RESET}" "$1" >&2
  [ -z "${2:-}" ] || printf '    %s%s\n' "$(t "How to fix it: " "处理方法：")" "$2" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) PREFIX="${2:?$(t "--prefix needs a directory" "--prefix 缺少目录")}"; shift 2 ;;
    --no-start) START=0; shift ;;
    -h | --help) usage; exit 0 ;;
    *) printf '%s %s\n\n' "$(t "Error: unknown option" "错误：未知选项")" "$1" >&2; usage >&2; exit 2 ;;
  esac
done

cd "$(dirname "$0")"

step "$(t "Checking the requirements" "检查依赖")"
[ "$(id -u)" -ne 0 ] || fail "$(t "Cannot install as root" "无法以 root 身份安装")" "$(t "Switch to an ordinary user and try again" "切换到普通用户后重试")"
case "${OS}" in
  Linux) ;;
  Darwin)
    # What the virtual machine needs, before anything is downloaded.
    [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || fail "$(t "macOS $(sw_vers -productVersion) is not supported" "不支持 macOS $(sw_vers -productVersion)")" "$(t "Update to macOS 14 or later" "升级到 macOS 14 或更高版本")"
    [ "$(sysctl -n kern.hv_support 2>/dev/null)" = 1 ] || fail "$(t "This Mac cannot run virtual machines" "这台 Mac 无法运行虚拟机")" "$(t "Install Team Harness on another computer" "在另一台电脑上安装 Team Harness")"
    if [ ! -e "${HOST_HOME}/vm/th" ]; then
      [ "$(df -g "${HOME}" | awk 'NR==2{print $4}')" -ge 15 ] || fail "$(t "Less than 15 GB of disk space is free" "可用磁盘空间不足 15 GB")" "$(t "Free some space and try again" "清理磁盘后重试")"
      # The admin console is always there, and nothing would say why it does not open.
      ! nc -z 127.0.0.1 17788 2>/dev/null || fail "$(t "Port 17788 is in use" "端口 17788 已被占用")" "$(t "Quit the program that uses it: lsof -nP -iTCP:17788 -sTCP:LISTEN" "退出占用它的程序，查看是哪一个：lsof -nP -iTCP:17788 -sTCP:LISTEN")"
    fi
    ;;
  MINGW* | MSYS* | CYGWIN*) fail "$(t "This script is for Linux and Mac" "这个脚本用于 Linux 和 Mac")" "$(t "Run this in PowerShell: powershell -ExecutionPolicy Bypass -File .\\install.ps1" "在 PowerShell 中运行：powershell -ExecutionPolicy Bypass -File .\\install.ps1")" ;;
  *) fail "$(t "The operating system ${OS} is not supported" "不支持的操作系统 ${OS}")" "$(t "Install it on Linux, on a Mac or on Windows" "请在 Linux、Mac 或 Windows 上安装")" ;;
esac

node_ok() {
  [ "${OS}" != Darwin ] || [ -x "${NODE_HOME}/bin/node" ] || return 1
  command -v node >/dev/null && { [ "${OS}" = Darwin ] || command -v npm >/dev/null; } &&
    node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(${NODE_OK}?0:1)" 2>/dev/null
}
fetch() {
  if command -v curl >/dev/null; then curl -fsSL --retry 3 "$1" -o "$2"; else wget -qO "$2" "$1"; fi
}
# Downloads from nodejs.org, verifies the sha256 and only then puts it in place. set -e has no effect when called in
# front of ||, so every step is joined with &&.
download_node() (
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) t "there is no build for $(uname -m)" "没有适用于 $(uname -m) 的版本" && exit 1 ;;
  esac
  url="https://nodejs.org/dist/latest-${NODE_LINE}.x"
  system=linux
  [ "${OS}" != Darwin ] || system=darwin
  # curl does not know the proxy set in the system of a Mac.
  if [ "${OS}" = Darwin ] && [ -z "${HTTPS_PROXY:-${https_proxy:-}}" ]; then
    proxy="$(scutil --proxy | awk '$1=="HTTPSEnable"{on=$3} $1=="HTTPSProxy"{host=$3} $1=="HTTPSPort"{port=$3} END{if(on==1) print "http://" host ":" port}')"
    [ -z "${proxy}" ] || export HTTPS_PROXY="${proxy}"
  fi
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/team-harness-node.XXXXXX")" || exit 1
  trap 'rm -rf "${tmp}"' EXIT
  fetch "${url}/SHASUMS256.txt" "${tmp}/sums" &&
    line="$(grep -E "^[0-9a-f]{64}  node-v[0-9.]+-${system}-${arch}\.tar\.gz$" "${tmp}/sums")" &&
    fetch "${url}/${line##* }" "${tmp}/node.tar.gz" || exit 1
  # macOS has another command for it.
  got="$(sha256sum "${tmp}/node.tar.gz" 2>/dev/null || shasum -a 256 "${tmp}/node.tar.gz")"
  [ "${got%% *}" = "${line%% *}" ] || { t "the checksum of the file is wrong" "文件校验未通过"; exit 1; }
  mkdir "${tmp}/new" && tar -xzf "${tmp}/node.tar.gz" -C "${tmp}/new" --strip-components=1 &&
    "${tmp}/new/bin/node" --version && mkdir -p "$(dirname "${NODE_HOME}")" &&
    rm -rf "${NODE_HOME}" && mv "${tmp}/new" "${NODE_HOME}"
)
[ "${OS}" != Darwin ] || export PATH="${NODE_HOME}/bin:${PATH}"
# A package has brought one along (scripts/package.ts).
if [ -n "${TH_HOST_PACKAGE:-}" ] && ! node_ok; then
  rm -rf "${NODE_HOME}"
  mv "${TH_HOST_PACKAGE}/node" "${NODE_HOME}"
  hash -r
fi
if ! node_ok; then
  old=""
  [ "${OS}" = Darwin ] || old="$(node -p process.versions.node 2>/dev/null || true)"
  export PATH="${NODE_HOME}/bin:${PATH}"
  hash -r
  if ! node_ok; then
    printf '  %s\n' "$(t "${old:+Node.js ${old} is not supported. }Downloading Node.js ${NODE_LINE#v}, only for Team Harness" "${old:+不支持 Node.js ${old}，}正在下载 Node.js ${NODE_LINE#v}，仅供 Team Harness 使用")"
    said="$(download_node 2>&1)" ||
      {
        why="$(printf '%s' "${said}" | tail -n 1)"
        [ "${OS}" != Darwin ] || fail "$(t "Cannot download Node.js: ${why}" "无法下载 Node.js：${why}")" \
          "$(t "Check that this Mac can open https://nodejs.org, then run install.sh again" "确认这台 Mac 能打开 https://nodejs.org，再重新运行 install.sh")"
        fail "$(t "Cannot download Node.js: ${why}" "无法下载 Node.js：${why}")" \
          "$(t "Install Node.js 24 from 24.14, or 26 or later, by hand: https://nodejs.org" "手动安装 Node.js 24.14 以上的 24 版，或 26 及更高版本：https://nodejs.org")"
      }
    hash -r
  fi
fi
ok "Node.js $(node -p process.versions.node)"

step "$(t "Installing" "安装")"
chosen="${PREFIX}"
if [ "${OS}" = Darwin ]; then
  PREFIX="${PREFIX:-${HOME}/.local}"
  node --disable-warning=ExperimentalWarning src/host/install.ts "${PREFIX}" || exit 1
else
  log="$(mktemp "${TMPDIR:-/tmp}/team-harness-install.XXXXXX")"
  if [ -z "${PREFIX}" ]; then
    PREFIX="$(npm prefix -g)"
    # The whole directory of the downloaded Node.js is replaced when its version changes, so the command cannot be in it.
    if [ "${PREFIX}" = "${NODE_HOME}" ] || { [ ! -w "${PREFIX}/lib" ] && [ ! -w "${PREFIX}" ]; }; then PREFIX="${HOME}/.local"; fi
  fi
  # Every version has a directory of its own, which the admin console uses to update and roll back
  # (src/config/versions.ts).
  node --disable-warning=ExperimentalWarning scripts/install.ts "${PREFIX}" >>"${log}" 2>&1 ||
    fail "$(t "The installation was not completed" "安装未完成")" "$(t "See the log ${log}" "查看日志 ${log}")"
  rm -f "${log}"
fi
bin="${PREFIX}/bin/team-harness"
version="$("${bin}" --version)"
ok "$(t "Installed team-harness ${version} in ${PREFIX}/bin" "已安装 team-harness ${version} 到 ${PREFIX}/bin")"

# If the directory of the command is not in PATH, adds it to the configuration file of the current shell. If the place
# was given by hand, nothing is changed and there is only a hint.
add_to_path() {
  path_line="export PATH=\"${PREFIX}/bin:\$PATH\""
  case "${SHELL##*/}" in
    bash) rc="${HOME}/.bashrc" ;;
    zsh) rc="${ZDOTDIR:-${HOME}}/.zshrc" ;;
    *) rc="" ;;
  esac
  if [ -n "${chosen}" ] || [ -z "${rc}" ]; then
    warn "$(t "${PREFIX}/bin is not in PATH. Add this to the configuration file of your shell: ${path_line}" "${PREFIX}/bin 不在 PATH 中，请将以下内容添加到 shell 配置文件：${path_line}")"
  else
    grep -qxF "${path_line}" "${rc}" 2>/dev/null || printf '\n# Team Harness\n%s\n' "${path_line}" >>"${rc}"
    ok "$(t "Added ${PREFIX}/bin to PATH in ${rc}. This takes effect in new terminals" "已将 ${PREFIX}/bin 添加到 PATH（${rc}），在新打开的终端中生效")"
  fi
}
case ":${PATH}:" in
  *":${PREFIX}/bin:"*) ;;
  *) add_to_path ;;
esac

# The installed program looks for missing system dependencies and system restrictions that have to be lifted, and
# repairs them; if administrator rights are needed, sudo asks for the password.
step "$(t "Checking the runtime environment" "检查运行环境")"
"${bin}" doctor --fix || warn "$(t "Not everything could be repaired; you can go on in the setup wizard" "部分问题未能自动修复，可以在安装向导中继续处理")"

if [ "${START}" -eq 1 ] && [ -t 1 ]; then
  step "$(t "Opening the setup wizard" "打开安装向导")"
  exec "${bin}"
fi
step "$(t "Installed" "安装完成")"
printf '  %s\n' "$(t "Run team-harness to open the setup wizard." "运行 team-harness 打开安装向导。")"
