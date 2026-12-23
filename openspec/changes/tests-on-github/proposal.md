## Why

The repository has no checks on GitHub. Every full test run happens on one shared computer, where tests with a time limit miss it when the computer is busy and merges wait for each other. The repository is public, so GitHub runs its tests at no cost, on many machines at once.

## What Changes

- `.github/workflows/tests.yml` runs the type check, every test, the build and `pnpm test:ui` for each push, on Linux with the Node and pnpm versions the README names, and answers in under four minutes.
- The answer is a commit status named `dusk/tests` on exactly the pushed commit, with the failing tests by name in a small file next to the run.
- A failing test gives a red status and a run that still ends as successful, because GitHub mails the owner when a run fails. One repository variable turns that into a normal red run.
- `.github/workflows/versions.yml` checks once a day, and on demand, the oldest and the newest Node, pnpm 10, 11 and 12, and an install from `git archive` into a folder with a space in its name.
- The scripts that open Chrome or a made-up inbox leave no process and no folder behind, however they end.

## Capabilities

### New Capabilities
- `tests-on-github`: GitHub's machines test every push and publish one answer per commit.

### Modified Capabilities

## Impact

- New files under `.github/workflows/` and `scripts/ci/`, tests for those scripts, and a short section in the README.
- Dusk itself changes in two SQL statements that Node 24.0 to 24.6 refuse, which the daily check found. Nothing runs in a private repository or for a fork's pull request.
