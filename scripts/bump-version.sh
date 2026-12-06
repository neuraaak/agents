#!/usr/bin/env bash
# Ecrit une nouvelle version dans VERSION, la source unique de la version du
# depot. Le tag vX.Y.Z et la GitHub Release sont crees par 02-tag-sync au merge
# sur main ; ce script ne touche ni a git ni au CHANGELOG.
set -euo pipefail

usage() {
    printf 'Usage: %s X.Y.Z\n' "$(basename "$0")" >&2
}

if [ "$#" -ne 1 ]; then
    usage
    exit 1
fi

case $1 in
--help | -h)
    usage
    exit 0
    ;;
esac

new_version=$1
semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
if ! [[ $new_version =~ $semver ]]; then
    printf 'Erreur: version invalide "%s", attendu X.Y.Z (semver sans prefixe v)\n' "$new_version" >&2
    exit 1
fi

repo_dir=$(cd "$(dirname "$0")/.." && pwd -P)
version_file="$repo_dir/VERSION"

old_version=""
[ -f "$version_file" ] && old_version=$(tr -d '[:space:]' <"$version_file")

if [ "$old_version" = "$new_version" ]; then
    printf 'VERSION vaut deja %s, rien a faire\n' "$new_version"
    exit 0
fi

printf '%s\n' "$new_version" >"$version_file"
printf 'VERSION : %s -> %s\n' "${old_version:-(aucune)}" "$new_version"
