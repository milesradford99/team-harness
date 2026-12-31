#!/bin/bash
# Whether all checks (.github/workflows/ci.yml) passed on main for the commit of a version tag. No draft of a release is
# made without that. A commit that only changes documents and images starts no checks, so the one before it counts then.
#   GH_REPO=<owner/name> scripts/package/checked.sh [commit]
set -euo pipefail
commit="$(git rev-parse "${1:-HEAD}^{commit}")"
fail() { echo "::error::$1"; exit 1; }

for tested in $(git rev-list --first-parent "${commit}"); do
  # The same files as in ci.yml
  changed="$(git diff --no-renames --name-only "${tested}" "${commit}" -- . ':!*.md' ':!docs/assets'
    git diff --no-renames --name-only "${tested}" "${commit}" -- test/fixtures)"
  [ -z "${changed}" ] || break
  runs="$(gh api "repos/${GH_REPO}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${tested}" \
    --jq '.workflow_runs[] | .conclusion // "running"')"
  if grep -qx success <<<"${runs}"; then
    echo "✓ All checks passed on ${tested}"
    exit 0
  fi
  if grep -qx running <<<"${runs}"; then
    fail "The checks of ${tested} on main are still running. Once they have passed, choose \"Re-run failed jobs\" here."
  fi
  [ -z "${runs}" ] || fail "The checks of ${tested} on main did not pass (${runs//$'\n'/, }), so there is no draft of a release."
done
fail "${commit} was not checked on main, so there is no draft of a release. Tag a commit of main whose checks have passed."
