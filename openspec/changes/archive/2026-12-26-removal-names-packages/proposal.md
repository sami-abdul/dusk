## Why

Somebody who never saw Dusk before installed it on a computer without pnpm, used it and removed it again. Two folders stayed behind, and the removal could not say what to do with them.

- The folder in which pnpm keeps packages held 223 MB. The removal named it, and said "which your own projects share if you use pnpm". This person did not know what pnpm is.
- `~/.npm` held 36 MB. There npm keeps the pnpm that it fetched for the build. The removal did not name it.

Dusk cannot find out who else uses such a folder. pnpm notes its projects only since version 10.27, not all of them, and a project on a disk that is not attached looks like one that is gone. A wrong "nothing else uses them" would cost a person packages of their own.

## What Changes

- Dusk keeps what it fetches for its builds in its own folder: the packages, a pnpm when there is none, and some 100 MB that pnpm 11 and later fetch from the registry to check each package. The next update still needs less, and a removal takes all of it along.
- The install no longer says that something stays behind.
- A copy that has its packages outside already goes on there, because an earlier version or a build by hand put them there. Its removal names those folders, with their size, and says that Dusk cannot tell whether other projects use them.

## Capabilities

### New Capabilities

### Modified Capabilities
- `update-command`: what the builds fetch stays in Dusk's folder, and a removal says which packages it leaves.

## Impact

- `scripts/lib/make.mjs`, `scripts/lib/versions.mjs`, `scripts/lib/install.mjs`, `scripts/lib/remove.mjs`.
- `scripts/lib/copies.mjs`: the size of a folder does not count what links in it lead to.
- `scripts/ci/try-commands.mjs` and `scripts/mac-check/parts/readme.mjs`: after a removal nothing of pnpm or npm may be new in the home folder.
- `docs/running.md`.
- `server/src/__tests__/move-and-remove.test.ts` and `server/src/__tests__/update-command.test.ts`, with the stand-ins for pnpm and npm in `server/src/__tests__/fixtures/small-product.ts` and `server/src/__tests__/fixtures/small-product/`.
- A person who uses pnpm for other projects fetches some packages a second time, 250 MB at most. With pnpm 11 or later that is 100 MB more, for the check of each package.
