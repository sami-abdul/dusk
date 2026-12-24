#!/bin/sh
# Stands in for pnpm: "installs" nothing but a line for each time, and "builds" by copying. A file named after a
# fault causes it.
case $1 in
  --version) echo 10.0.0 ;;
  install)
    if [ -e fails-to-install ]; then
      echo 'ERR_PNPM_META_FETCH_FAIL  GET https://registry.example/zod: getaddrinfo ENOTFOUND registry.example' >&2
      exit 1
    fi
    # Where the real one keeps the packages of every project, unless it is told another folder. It notes which.
    store=$HOME/.local/share/pnpm/store
    while [ $# -gt 0 ]; do
      if [ "$1" = --store-dir ]; then store=$2; fi
      shift
    done
    # And, since version 11, what the registry says about each of them.
    cache=${pnpm_config_cache_dir:-$HOME/.cache/pnpm}
    mkdir -p "$store/v10" "$cache" node_modules packages/shared/node_modules server/node_modules web/node_modules
    echo installed >> "$store/v10/files"
    echo known > "$cache/metadata"
    printf '{\n  "nodeLinker": "isolated",\n  "storeDir": "%s/v10"\n}\n' "$store" > node_modules/.modules.yaml
    ;;
  build)
    node scripts/build-stamp.mjs begin || exit
    # The real build runs its parts through pnpm, by name.
    if ! command -v pnpm >/dev/null; then
      echo 'sh: pnpm: command not found' >&2
      exit 127
    fi
    if [ -e waits-in-the-build ]; then sleep 60; fi
    if [ -e fails-to-build ]; then
      echo "src/index.ts(1,1): error TS1005: ';' expected." >&2
      exit 2
    fi
    mkdir -p web/dist packages/shared/dist
    cp -R server/src/. server/dist
    cp -R web/src/. web/dist
    cp packages/shared/src/brand.ts packages/shared/dist/brand.js
    node scripts/build-stamp.mjs done
    ;;
esac
