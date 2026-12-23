## Context

The runner gives a test five seconds and a hook ten. The suite has 2,817 server tests, 652 web tests and 142 in `packages/shared`. [slow-tests.md](slow-tests.md) lists every test that took a second or more alone, waits for real time or measures speed with a clock, with its times before this change.

Two causes cover almost all of the slow ones:

- **A process per history read.** A test writes a stand-in for the `t3-history` command, and Dusk starts it as it would start the real one. A node start costs 40 to 80 ms on a quiet computer and 200 to 400 ms on a busy one. One sync reads several times, and one test syncs several times. One test started 86 readers.
- **Ten promises in one test.** The tests named after review rounds add up the time of everything a round found.

## Decisions

### History reads run inside the test process

`readFixturesInProcess()` already did this for two files. It now runs before every server test, from `server/test/in-process-history.ts`. The stand-in script gets the same arguments, files and exit code as a process would.

Only a plain node script runs this way, one that reads files and a database, writes its answer and ends. Everything else starts as a process, as it did: a shell script, a missing file, a folder, a file that may not be run, a query no program can be given, and a script that waits, starts a program or requires anything else. The list says what may run inside, not what may not, so a new kind of script gets a process. A test about the process itself calls `readFixturesAsProcesses()`, and `in-process-reader.test.ts` compares the two ways of reading. A test file that answers the reads with a spy of its own keeps it.

Rejected: a small compiled stand-in. It would need building on every computer, and the tests' scripts differ.

### The 502 where 504 was expected was the test

The "Round 10" test ran past its five seconds. The runner reports that and starts the next test, but the first one's code keeps running. It then restored the stand-in for sending, and used up an answer the next test had queued. The next test's message went to the real send function, which found no command and answered 502.

Proof: with Round 10's limit lowered to 1,000, 1,500, 2,000 and 2,500 ms, Round 11 failed each time with "expected 502 to be 504". With no time-out it passed each time. Dusk answers a send that ran out of time with 504, and a test of its own now says so.

The cure is a test short enough not to run out of time.

### Checks are counted as they run

Counting `expect(` in the source would miss a check lost from a loop or a helper. A setup file outside the repository logs each check a test runs: the matcher and the value it expects. A wait that polls counts once. Each pull request compares the log before with the log after, and says both numbers.

### Waiting

- Something should happen: wait for that thing.
- Nothing should happen: wait for the work that could cause it to end, then check. The sync service gets a way to say that everything it started has ended.
- Something should happen later: move a clock the test owns.

### Speed tests count work

Each one counts what its fault did too often: reads, comparisons, or steps between two turns of the event loop. Each is tried with the old fault put back.

For a long thread that is the characters Dusk's patterns go through, set against the length of the thread. `textRead()` counts them where every pattern passes, in `RegExp.prototype.exec`. The result is the same on every computer, and it does not grow with the thread. Node runs patterns slower for the rest of a process after that, so these tests have a file of their own.

An open page waits as long as the work between two turns of the event loop takes. `textReadInTurns()` gives the most characters gone through between two turns, and a test sets that against the number of all. Dusk also lets other work in after 8 ms by the clock. So such a test sets the clock: eight milliseconds further at each look, or standing still when the turn between two threads is what counts.

For a sync of many threads it is the queries Dusk sends T3 and the rows it gets back.

### A test sets its own date

A test whose data carries a date, for code that compares it with today, sets the clock to that day. One such test had replies of 16 December, and the store looks 14 days back: it would have failed for everybody from 30 December.

The whole suite ran on GitHub's machines with their clock and time zone changed, to find these tests: at each hour of the day, around midnight in UTC and in Pakistan, at the turn of the year, at both changes of summer time, on 29 February and in 17 time zones.

### Order of work

One pull request per file or two, merged at once, because others add tests to the same files. The files with the most seconds come first.
