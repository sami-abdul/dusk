## 1. Find them

- [x] 1.1 Run the whole suite once and list every test over one second, every wait for real time and every check on a stopwatch
- [x] 1.2 Time the slow ones alone and write the list in `slow-tests.md`
- [x] 1.3 Find out whether the 502 where 504 was expected is a fault in the product or in the test

## 2. Make them steady, a file or two per pull request

- [x] 2.1 Answer history reads inside the test process in every server test that is not about the process
- [ ] 2.2 Split the tests that hold many promises, and give each a name that says what a person gets
  - First `qa-polish-final` and `multi-ask-answer-isolation`: several asks and one answer, one ask and one answer, starting a thread. A block reads the inbox once in steps, as "Reading 20 busy threads" does, and has one short test per row.
  - Then `automation-and-qa-pr11`, whose tests named after review rounds hold the most, `slice4-catalog-and-native-input`, `t3-backend-pr11` and `pr12-r1-t3-and-decisions`, and then the rest of [slow-tests.md](slow-tests.md).
- [ ] 2.3 Replace each sleep with the event it stood for, or with a clock the test moves
  - `t3-host` and `stale-sends` are almost two thirds of the server tests' time now, and most of that is waiting. `SyncEngine` needs a way to say that everything it started has ended, and `t3-host` a second update to wait for instead of 100 to 300 ms.
- [x] 2.4 Turn the stopwatch checks on long threads and busy syncs into a count of work, and put each old fault back to see it fail
- [ ] 2.5 Do the same for the checks left in the list: 5,000 conversations in `packages/shared`, the wait `workstreams.test.ts` stops, and three in `t3-host.test.ts`
- [x] 2.6 Run every test with other clocks and time zones, and give each one that fails a clock of its own
- [x] 2.7 Fix what turns out to be a fault in the product, with a test that fails without the fix. Keep a postponed item when the repeat and a newer question arrive together, with tests for local and linked threads
- [x] 2.8 Use each test's own clock to judge when work last moved and how old the earlier mail is
- [x] 2.9 Give the test that reads a postponed answer on another computer a day the person can pick all year
- [x] 2.10 Test the command with its Node warning flag, handle cleanup when a process finishes first and wait for linked cards alongside workstreams
- [ ] 2.11 Test a linked T3 form with a request ID of 501 to 512 characters and bring the 500-character limit on answers in line with the form

## 3. Prove it

- [ ] 3.1 Compare the checks before and after: none is gone
- [ ] 3.2 Five passes in a row in a container with two cores and 4 GB
- [ ] 3.3 One pass in that container while other work keeps the cores busy
- [ ] 3.4 The time the suite takes there and on four cores
