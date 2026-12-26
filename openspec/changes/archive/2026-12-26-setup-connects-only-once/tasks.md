## 1. Never undo a user disconnect

- [x] 1.1 Report `disconnected: true` on this device in the setup map when the person disconnected it, and stop automatic connects on step 2 as soon as it is seen
- [x] 1.2 Accept `automatic: true` on `POST /api/environments/connect`, skip disconnected or already-paired machines, and never clear a stored disconnect from an automatic connect

## 2. Show refusals and configured command errors at once

- [x] 2.1 Report `opening: true` on this device only while T3's files are ready and either T3 is not answering yet or its unconfigured `t3` command is missing, never after a failed pairing attempt or for a missing configured `T3_CLI_BIN`
- [x] 2.2 Enter step 2's opening wait only when `opening` is true

## 3. Skip tidying when going on without T3 while opening

- [x] 3.1 Send "Go on without T3" directly to Connectors whenever step 2 is in a missing state, including `opening`

## 4. Ignore stale setup-map answers when entering step 2

- [x] 4.1 Advance the setup-map turn floor when step 2 opens or is returned to so older in-flight answers from other steps are ignored

## 5. Checks

- [x] 5.1 Add server and web tests for all four repairs, each proven to fail without its fix
- [x] 5.2 Run type checks and all affected test files, then verify full tests on GitHub
