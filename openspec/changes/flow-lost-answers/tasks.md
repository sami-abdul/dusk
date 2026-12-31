## 1. Keep returned answers visible

- [x] 1.1 Preserve words for seven days from return, including after a restart or a change to the list.
- [x] 1.2 Explain a missing question and preserve uncertainty in the shared snapshot.
- [x] 1.3 Check old rows, replacement, Undo, expiry and removal after 90 days.

## 2. Recover waiting presses

- [x] 2.1 Pick up a waiting press after a clock rollback without sending twice or shortening Undo.

## 3. Keep the answer with its question

- [x] 3.1 Include the original reason and replace obsolete retry instructions for missing questions.
- [x] 3.2 Refuse a new press while an earlier answer to that entry is pending.
- [x] 3.3 Check the dispatch record after a failed check and leave unfinished work for restart.
- [x] 3.4 Take a write lock for the schema upgrade only when the return time column is missing.
