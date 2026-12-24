#!/bin/sh
# Stands in for npm where it fetches a pnpm and runs it: exec <options> -- pnpm <what pnpm is to do>
cache=$HOME/.npm
while [ "$1" != -- ]; do
  case $1 in --cache=*) cache=${1#*=} ;; esac
  shift
done
shift 2
mkdir -p "$cache/_npx/a1a38f5f0f780954"
echo '{ "_npx": { "packages": ["pnpm@10"] } }' > "$cache/_npx/a1a38f5f0f780954/package.json"
exec sh "$(dirname "$0")/pnpm.sh" "$@"
