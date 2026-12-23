#!/bin/sh
# Stands in for pnpm: "installs" nothing and "builds" by copying. A file named after a fault causes it.
case $1 in
  --version) echo 10.0.0 ;;
  install)
    if [ -e fails-to-install ]; then
      echo 'ERR_PNPM_META_FETCH_FAIL  GET https://registry.example/zod: getaddrinfo ENOTFOUND registry.example' >&2
      exit 1
    fi
    mkdir -p node_modules packages/shared/node_modules server/node_modules web/node_modules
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
