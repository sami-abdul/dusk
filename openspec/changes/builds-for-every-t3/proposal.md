## Why

Whoever wants Dusk in the window of T3's desktop app has to build T3's interface on their own computer: its source, its packages and 3 GB of room, and again after each update. T3 brings out up to four versions a day. The interface has to be made for exactly the version that runs, so somebody else should make it, once, for everybody.

## What Changes

- A workflow on GitHub looks every 30 minutes which versions of T3 have no build, and starts one run for each. That run builds the version, tries it in T3's real desktop app and puts it into one release of this repository, with a list that a program can read.
- They build again when what Dusk adds to T3's interface changed.
- A version that does not fit is named in that list and in one issue, and is not tried for ever.
- A description of Dusk for the public directory of T3 extensions lies beside the builds. Nothing is sent there.
- No build has the 3D models of iPhones and an iPad in T3's device view, since nobody has a license to hand them on. That includes the build that a person makes on their own computer.
- No workflow of this repository uses a cache any more, since code without rights could write into it.
- Nothing is published until the repository's variable `T3_BUILDS` is `on`.

## Capabilities

### New Capabilities

- `ready-builds-for-t3` covers which versions get a build, how it is tried, what is in it and what is published.

### Modified Capabilities

- `tests-on-github`: no cache, and so a push to `main` with new packages is left out like any other that repeats tests.

## Impact

- `.github/workflows/t3-builds.yml`, `.github/workflows/t3-build.yml` and `scripts/t3-builds/`, which people who install Dusk do not get.
- `scripts/lib/inside-t3-build.mjs`: the source and the build, moved out of `scripts/lib/inside-t3.mjs`, and where the ready builds are.
- `server/src/__tests__/checks-on-github.test.ts`: one job of one workflow may write releases and issues, and no workflow has a cache.
- `scripts/lib/inside-t3-models.mjs`, `scripts/lib/inside-t3-pieces.mjs`: what is taken out of T3's source, for every build.
- `.github/workflows/tests.yml`, `.github/workflows/t3.yml`, `scripts/ci/look.mjs`, `server/src/__tests__/tests-left-out.test.ts`: without the cache.
- `server/src/__tests__/t3-builds.test.ts`: the tests, with made-up answers of GitHub.
- `scripts/lib/picture-cards.mjs`, `scripts/readme-picture.mjs`: the made-up cards of the README picture, shared with the pictures of the listing.
- `server/src/__tests__/notices.test.ts`: it reads each `NOTICES.md`, since the pictures of the listing have one beside them.
- `.gitattributes`, `scripts/ci/README.md`: what stays out of the archive, and the page that lists the workflows.
