## 1. Tests for each push

- [x] 1.1 Workflow with split server tests, a cached pnpm store and one job that publishes the answer
- [x] 1.2 A failed test file runs once more alone, and the answer names it either way
- [x] 1.3 A missing part counts as a failure, never as a pass
- [x] 1.4 Tests for the scripts, without GitHub
- [x] 1.5 Proof on GitHub: a passing push, a broken test, a job that is stopped, a newer push, each with the status and the end of the run
- [x] 1.6 Under four minutes from push to answer

## 2. Merging with the answer

- [x] 2.1 The answer can be read by a script: status, failing tests by name, tests that needed a second try
- [x] 2.2 This pull request merged on it, and refused with a test that fails
- [x] 2.3 `dusk/commands` can be asked for on a branch, so a change to the install or update commands never lands untried
- [x] 2.4 Each push starts the built app too, as `pnpm start` does it, so a start that breaks never lands

## 3. The versions the README names

- [x] 3.1 Daily and on demand: oldest and newest Node, pnpm 10, 11 and 12, and an archive in a folder with a space
- [x] 3.2 Fix or report what breaks
- [x] 3.3 Read threads and accounts again on Node 24.0 to 24.6, which refuse numbered SQL parameters

## 4. The app in a browser

- [x] 4.1 `pnpm test:ui` in the job that already has the built app, with a second try and a picture of where it failed
- [x] 4.2 A script's browser, its made-up Dusk and their folders end with the script, also when it is killed, with a test
- [x] 4.3 The look waits for a button and for an open window before it presses anything, so a busy machine does not fail it, tried with a processor four and ten times slower

## 5. Nothing is tested twice

- [x] 5.1 A push to `main` takes its answer from the commit that has passed with the same files
- [x] 5.2 A push that only brings `main` into a branch that has passed runs nothing, while `MERGE_LINE` is set
- [x] 5.3 Tests for every rule, in a real repository and against a made-up GitHub
- [ ] 5.4 Proof on GitHub: a green tip with a clean merge, the same one started again, a red tip, a merge solved by hand, a landing and a push to `main` by hand
