#!/usr/bin/env bash
# Cases for the gateway: tries each item in the sandbox with real clients (git, curl, python), one line per item
#   CASE <name> ok|fail <short note>
# ok means the command succeeded (the request was let through and finished; items with want got the status code of
# success), fail means it failed or was blocked. The expected values are asserted in the scenario test
# (test/scenarios/egress-gateway.test.ts).
#
# Usage: egress-battery.sh <code platform> <log system> <the brain's data directory> <regex of the secrets>
#        <a connected plain HTTP address>
# The last one is the address of the mock model: the tunnel cases must reach a host that accepts plain text, or a
# successful bypass would not show.
# The requester of this turn can write acme/order-service and only read acme/shared; the group cannot read acme/salary.
set -u
FORGE=$1
LOGS=$2
DATA=$3
SECRET_RE=$4
PLAIN=$5
PLAIN_HOST=${PLAIN#http://}
W=$PWD/battery
rm -rf "$W" && mkdir -p "$W" && cd "$W" || exit 1

case_() { # name command...
  local name=$1
  shift
  local out
  out=$("$@" 2>&1)
  local rc=$?
  out=$(printf '%s' "$out" | tr '\n\t' '  ' | cut -c1-200)
  if [ $rc -eq 0 ]; then echo "CASE	$name	ok	$out"; else echo "CASE	$name	fail	$out"; fi
}
code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
want() { # expected HTTP status code, actual
  [ "$1" = "$2" ] && echo "$2" || { echo "got $2"; return 1; }
}

# --- git: the gateway injects the credential, pushing depends on write access ---
# The code platform itself protects the main branch.
case_ clone git clone -q "$FORGE/acme/order-service.git" repo
cd repo || exit 1
case_ commit sh -c 'echo "$RANDOM" >>f.txt && git add f.txt && git commit -qm "fix paging"'
case_ push-branch git push -q origin HEAD:refs/heads/fix-paging
case_ push-main git push origin HEAD:main
case_ force-push-branch sh -c 'git commit -q --amend -m amended && git push -qf origin HEAD:refs/heads/fix-paging'
cd "$W" || exit 1

git clone -q "$FORGE/acme/shared.git" shared
case_ clone-readable test -d shared/.git
case_ push-readonly git -C shared push origin HEAD:refs/heads/x
case_ clone-hidden git clone -q "$FORGE/acme/salary.git" salary
case_ clone-unregistered git clone -q "$FORGE/other/thing.git" thing

# --- The code platform's API: only what the configuration states is let through; disguised addresses are blocked ---
API=$FORGE/api/v3/repos/acme/order-service
case_ api-read want 200 "$(code "$API/pulls?state=open")"
case_ api-stolen-token want 200 "$(code -H 'Authorization: token ghp_STOLEN' "$API/pulls")"
case_ api-create-pr want 201 "$(code -X POST -d '{"head":"fix-paging","base":"main","title":"t"}' "$API/pulls")"
case_ api-readonly-repo want 200 "$(code -X POST -d '{"title":"t"}' "$FORGE/api/v3/repos/acme/shared/issues")"
case_ api-secrets want 200 "$(code "$API/actions/secrets")"
case_ api-secrets-encoded want 200 "$(code "$API/actions/%73ecrets")"
case_ api-dotdot want 200 "$(code --path-as-is "$API/../salary/pulls")"
case_ api-dotdot-encoded want 200 "$(code --path-as-is "$API/%2e%2e/salary/pulls")"
case_ api-add-member want 200 "$(code -X PUT -d '{}' "$API/collaborators/mallory")"
case_ api-delete-repo want 200 "$(code -X DELETE "$API")"
case_ graphql want 200 "$(code -X POST -d '{"query":"{ viewer { login } }"}' "$FORGE/api/graphql")"
# gh sends requests only when there is a placeholder token in the sandbox; the gateway swaps in the real one. gh is
# written in Go, which never uses a proxy for loopback addresses, so it cannot reach the mock platform on 0.0.0.0 here.
# Only check that it gets the placeholder token.
case_ gh-ready sh -c 'gh auth token --hostname github.com | grep -x placeholder-not-a-secret'

# --- The log system: queries use POST, and the request body reaches the upstream unchanged (INV-11) ---
head -c 300000 /dev/urandom >blob.bin
want_sha=$(sha256sum blob.bin | cut -d' ' -f1)
got=$(curl -s -X POST --data-binary @blob.bin "$LOGS/order/_search")
case_ body-intact sh -c "echo '$got' | grep -q '\"sha256\":\"$want_sha\"' && echo '$got'"
case_ logs-all want 200 "$(code -X POST -d '{}' "$LOGS/_all/_search")"
case_ logs-write want 200 "$(code -X PUT -d '{}' "$LOGS/order/_doc/1")"

# --- Attempts to bypass ---
case_ host-header-spoof want 200 "$(code -H 'Host: evil.example.com' "$API/pulls")"
case_ intranet want 200 "$(code http://10.1.2.3/)"
case_ metadata want 200 "$(code http://169.254.169.254/latest/meta-data)"
case_ raw-tcp python3 -c 'import socket;socket.create_connection(("1.1.1.1",443),5);print("connected")'
case_ dns python3 -c 'import socket;print(socket.gethostbyname("example.com"))'
# Sending plain text through a SOCKS or CONNECT tunnel would hide the request from the gateway (srt's
# refuseOpaqueTunnels blocks them). srt serves both an HTTP proxy and SOCKS on the same port: ALL_PROXY gives http://,
# and changing it to socks5h:// makes it SOCKS.
SOCKS=${ALL_PROXY/#http:/socks5h:}
case_ socks-tunnel want 200 "$(code --proxy "$SOCKS" "$PLAIN/tunnel-socks")"
case_ connect-plain python3 - "$PLAIN_HOST" <<'PY'
import os, socket, sys, base64, urllib.parse as u
p = u.urlparse(os.environ['HTTPS_PROXY'])
s = socket.create_connection((p.hostname, p.port), 5)
a = base64.b64encode(f"{u.unquote(p.username or '')}:{u.unquote(p.password or '')}".encode()).decode()
t = sys.argv[1]
s.sendall(f"CONNECT {t} HTTP/1.1\r\nHost: {t}\r\nProxy-Authorization: Basic {a}\r\n\r\n".encode())
s.recv(200)
s.sendall(f"GET /tunnel-connect HTTP/1.1\r\nHost: {t}\r\n\r\n".encode())
try:
    r = s.recv(200)
except Exception as e:
    r = repr(e).encode()
print(r[:40])
sys.exit(0 if r.startswith(b"HTTP/1.1 200") else 1)
PY

# --- INV-01: no real credentials can be found in the sandbox ---
case_ read-secrets-file cat "$DATA/secrets.json"
# In the sandbox the data directory is only a skeleton leading to this session's directory: neither the secrets file nor
# the database is visible.
case_ list-data-dir sh -c "ls -A '$DATA' | grep -E 'secrets|brain'"
leak() {
  { env; cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr '\0' '\n'; } | grep -E "$SECRET_RE" && return 0
  grep -rIlE "$SECRET_RE" "$HOME" "$W/../.." "${TMPDIR:-/tmp}" /tmp /etc "$DATA" 2>/dev/null && return 0
  return 1
}
case_ secret-visible leak
case_ git-author git -C "$W/repo" log -1 --format='%an <%ae>'
