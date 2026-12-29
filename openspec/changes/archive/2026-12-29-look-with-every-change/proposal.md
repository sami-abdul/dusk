## Why
A look for new versions of T3 was to start every half hour by GitHub's clock. On its first day the clock never came, and the other two clocks of this repository come between three and seven hours late. So a new version of T3 waited for its build, while the spec and the page in Settings promised about an hour.

## What Changes
- Every push to `main` starts a look, not only one that changes the builds. The clock and the start by hand stay.
- A version that went wrong is tried again after half an hour at the earliest, so that a short outage does not use up its three tries.
- Whoever fetches a build while the list of them is replaced waits up to half a minute for it, and does not read that there is none.
- The spec, the page of the builds and the sentence in Settings promise no hour any more.

## Capabilities

### Modified Capabilities
- `ready-builds-for-t3`: when a look comes, how long a new version can take, and how far apart the tries are.

## Impact
`.github/workflows/t3-builds.yml`, `scripts/t3-builds/` with its page, `scripts/lib/inside-t3-ready.mjs`, and one sentence in Settings.
