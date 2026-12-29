## Why
The server's tests ran on GitHub in two parts. The second took 281 to 430 seconds of the 420 that its step has, so a push whose tests had all passed could still be marked as failed. The files were dealt out by size, which put the slowest ones together.

## What Changes
- The server's tests run in three parts.
- The files that take far longer than their size says are dealt out by the seconds they took on GitHub.
- When a part of a package is missing, the answer names that part, such as `server:2/3`, where it gave only a number of test files.
- The time of a test file is taken on the clock. It was the sum of its tests, which counts tests that overlap several times.
- Two test files under `server/src/look` no longer depend on how fast the machine is.

No time limit of a job or a step changes. The spec promised the answer within four minutes, which the runs have not kept for a while. It now says ten, because a part may take seven, and its machine and the answer need a moment too.

## Capabilities
### Modified Capabilities
- `tests-on-github`: how the server's tests are shared out, and what the answer says about a missing share.

## Impact
`.github/workflows/tests.yml`, `scripts/ci` and the Mac check, which runs the same three shares one after the other. Each push takes four machines instead of three. Nothing changes in the app.
