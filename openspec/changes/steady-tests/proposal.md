## Why

A stranger who runs `pnpm test` on an older laptop sees red, and so do we when the computer is busy. Nothing is broken then: a test ran out of its five seconds, or a check measured milliseconds. On the day this change was written a merge stopped on four such tests, and each of them passed when it ran alone. One full run on a moderately busy computer had 164 server tests over one second and one failure.

Three habits cause it. Tests start a new process for each history read, dozens per test. Tests sleep for a guessed time and hope the work is done. Speed tests compare a stopwatch with a limit.

A test that runs past its limit also keeps running behind the next one and can break it, so one slow test shows up as two failures.

## What Changes

- Server tests answer T3 history reads inside the test process unless the test is about the process itself.
- A test waits for the thing it is about, or moves a clock it owns. No test sleeps for a guessed time, and no time limit grows.
- A speed test counts work: calls, rows read or steps taken. Each one is proven by putting its old fault back.
- The big tests that check ten promises in one go become one test per promise. Names say what a person gets, not which review round found it.
- Every check that exists today still exists. Each pull request says how many there were before and after.

## Capabilities

### New Capabilities
- `steady-tests`: the test suite gives the same answer on a slow, small or busy computer.

### Modified Capabilities

## Impact

- Test files and test setup in `packages/shared`, `server` and `web`.
- Product code only where a test finds a fault, or where a test needs to be told that work has ended.
- No change to what a person sees.
