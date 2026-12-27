#!/usr/bin/env bash
# Home Assistant builds the add-on from main, so every change on main that
# reaches the image must come with a new version and changelog entry.
#
#   release.sh version         the version in config.yaml
#   release.sh notes VERSION   that version's section of CHANGELOG.md
#   release.sh check BASE      fails if HEAD changes the add-on without a release
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
addon=homely-mqtt-addon
changelog=$addon/CHANGELOG.md

version_at() {
  git show "$1:$addon/config.yaml" | sed -nE 's/^version:[[:space:]]*"?([^"[:space:]]+)"?.*/\1/p'
}

fail() {
  echo "::error::$1"
  exit 1
}

check() {
  local base=$1 new old shipped
  new=$(version_at HEAD)
  old=$(version_at "$base")
  [[ -n $new ]] || fail "No version in $addon/config.yaml"
  grep -qxF "## $new" "$changelog" || fail "$changelog has no '## $new' heading"

  # Markdown and tests don't end up in the image
  shipped=$(git diff --name-only "$base" HEAD -- "$addon" ':(exclude)*.md' \
    ":(exclude)$addon/rootfs/app/test" ":(exclude)$addon/rootfs/app/vitest.config.mts")
  if [[ -z $shipped ]]; then
    echo "No change reaches users"
    return
  fi
  echo "Changes that reach users:"
  echo "$shipped"

  [[ $new != "$old" ]] || fail "These changes reach users as soon as they are on main: raise version in $addon/config.yaml (now $old) and add it to $changelog"
  [[ $(printf '%s\n%s\n' "$old" "$new" | sort -V | tail -n1) == "$new" ]] || fail "Version $new is lower than $old"
  echo "Releases $new"
}

case ${1:-} in
  version) version_at HEAD ;;
  notes) awk -v heading="## $2" '$0 == heading { found = 1; next } found && /^## / { exit } found' "$changelog" ;;
  check) check "$2" ;;
  *) fail "Usage: $0 version | notes VERSION | check BASE" ;;
esac
