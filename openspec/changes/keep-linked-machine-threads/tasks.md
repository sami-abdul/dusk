## 1. Reproduce

- [x] 1.1 Record what a real T3 sends on the thread list stream, with the details message
- [x] 1.2 Failing tests that replay the real order: full list, details, update, details again, reconnect

## 2. Keep what T3 did not take away

- [x] 2.1 Only a full list replaces the thread list
- [x] 2.2 Every other message kind handled or ignored on purpose, with a test for each
- [x] 2.3 A row or a message that cannot be read changes nothing

## 3. Bring cards back

- [x] 3.1 A card closed as gone from T3's list opens again when its thread is listed and still waits
- [x] 3.2 A card answered, replaced or recovered meanwhile closes for that reason, and one the person dealt with stays closed
- [x] 3.3 No alert for a card that comes back, or for an ask from before the update that is seen for the first time
- [x] 3.4 A failed read of an idle thread is tried again

## 4. From the review

- [x] 4.1 The first start of the new version decides which asks are old
- [x] 4.2 The end of a snooze is stored, so a restart with the machine offline keeps those cards hidden
- [x] 4.3 A thread whose row cannot be read keeps its updates, and a row without a readable ID closes nothing
- [x] 4.4 The tries of a read also end when the inbox cannot take the read
- [x] 4.5 An ask that T3 no longer sends takes no answer, since only a list that can be behind says who wrote. Changed since by `inbox-reply-followups`, 2.7
- [x] 4.6 A failed run alerts once, and the alert's link opens the card the run has now

## 5. Check

- [x] 5.1 The same steps against a real T3, on main and on this branch
- [x] 5.2 A snooze with the machine offline, and a failed run with the agent's report, against a real T3
- [x] 5.3 Typecheck, tests and build

## 6. A list row that is a moment behind

- [x] 6.1 Failing tests: a failed run, a question, two runs in a row, the same run tried again, an old failure in a renamed thread
- [x] 6.2 T3's numbers decide whether a row may change a thread's run and its requests
- [x] 6.3 A card opens again when T3 names its ask again, and a failure is as old as the end of its run
- [x] 6.4 The thread's own messages name the run and when it ended
- [x] 6.5 Runs that fail, questions and approvals against a real T3, on main and with this change
- [x] 6.6 The checks of 5.2 once more with this change, against the other T3 version
- [x] 6.7 The message that opens a thread's stream can name a newer run than the one that failed, or one that waits

## 7. A machine that must be connected again

- [x] 7.1 It alerts once each time T3 ends the pairing, also over a restart
- [x] 7.2 The same against a real T3
