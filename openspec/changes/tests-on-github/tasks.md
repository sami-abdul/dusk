## 1. Tests for each push

- [ ] 1.1 Workflow with split server tests, a cached pnpm store and one job that publishes the answer
- [ ] 1.2 A failed test file runs once more alone, and the answer names it either way
- [ ] 1.3 A missing part counts as a failure, never as a pass
- [ ] 1.4 Tests for the scripts, without GitHub
- [ ] 1.5 Proof on GitHub: a passing push, a broken test, a job that is stopped, a newer push, each with the status and the end of the run
- [ ] 1.6 Under four minutes from push to answer

## 2. Merging with the answer

- [ ] 2.1 The answer can be read by a script: status, failing tests by name, tests that needed a second try
- [ ] 2.2 This pull request merged on it, and refused with a test that fails

## 3. The versions the README names

- [ ] 3.1 Daily and on demand: oldest and newest Node, pnpm 10, 11 and 12, and an archive in a folder with a space
- [ ] 3.2 Fix or report what breaks
