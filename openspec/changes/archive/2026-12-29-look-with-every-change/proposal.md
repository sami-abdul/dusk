## Why
A look for new versions of T3 was to start every half hour by GitHub's clock. On its first day the clock never came, and the other two clocks of this repository come between three and seven hours late. So a new version of T3 waited for its build, while the spec and the page in Settings promised about an hour.

## What Changes
- Every push to `main` starts a look, not only one that changes the builds. The clock and the start by hand stay.
- The spec, the page of the builds and the sentence in Settings promise no hour any more.

## Capabilities

### Modified Capabilities
- `ready-builds-for-t3`: when a look comes, and how long a new version can take.

## Impact
`.github/workflows/t3-builds.yml`, its page in `scripts/t3-builds/`, and one sentence in Settings.
