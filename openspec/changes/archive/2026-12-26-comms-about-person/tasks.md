## 1. The contract

- [x] 1.1 Types and schemas for people and the panel in `packages/shared`
- [x] 1.2 Grouping by address, number and full name, with a person ID that stays the same
- [x] 1.3 `people` in the snapshot, and one stored conversation by its ID
- [x] 1.4 Tests for the joining rules: shared first names, one person on three channels, groups, shared mailboxes

## 2. Facts without a model

- [x] 2.1 Status line, who wrote last, channels and accounts, first and last contact, how long they have waited
- [x] 2.2 Open points on both sides, each with its message, in more languages than English
- [x] 2.3 The draft and its state, calls, T3 threads, tracker items and pull requests
- [x] 2.4 `GET /api/comms/people/:id/about`, a few milliseconds with 300 people and 5,000 threads

## 3. The summary

- [x] 3.1 A tidying task that sends only waiting conversations the person can see, after they agreed
- [x] 3.2 One stored summary per state of the conversation, with the last message, the plan and the time, and a cap per day
- [x] 3.3 Tests: no agreement, hidden and removed conversations, an instruction inside a message, a new message while the model runs
