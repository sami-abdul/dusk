## 1. One builder and one store

- [x] 1.1 Move the closing-block builder into its own file, with no change in what a card says
- [x] 1.2 Word linked asks with it, and file each one as a row in `cards` that closes when the ask closes
- [x] 1.3 Keep the history reader's passes away from rows of other machines: held cards, inactive threads, finished requests, thread list, workspace counts
- [x] 1.4 Keep one row for an ask of this computer while the history reader goes and comes back, with Done, Snooze, Hide and typed text kept and no second alert
- [x] 1.5 Update an install with open, closed, snoozed and alerted linked asks: none doubled, none lost, no second alert
- [x] 1.6 One card for a machine reached by two routes or paired again, and close the cards of a removed machine with that reason
- [x] 1.7 Done, Snooze, Later, Hide, Priority, Undo, Select, Closed and search on linked cards

## 2. One page and one reply path

- [x] 2.1 Show every card with `CardDetail`, with the conversation read over the link
- [x] 2.2 Send replies, choices and defaults of linked cards through the card routes
- [x] 2.3 Say sent, not sent or not known yet, and offer the same answer again
- [x] 2.4 Say what a sleeping machine or a read-only link cannot do, and keep typed text
- [x] 2.5 Answer an ask that is older than the messages T3 still lists
- [x] 2.6 Leave out what works only on this computer: model and lane
- [x] 2.7 Show a file that an agent of another machine names as its path, with the name of that machine
- [x] 2.8 Give linked cards the reply box of every other card: an answer for each question, the default, dictation and the queue, and files where the agent is on this computer
- [x] 2.9 Show a message that waited where the agent began with it with the history reader too, as T3 and the link do

## 3. Questions and approvals

- [x] 3.1 Questions: show them in the agent's words with T3's own choices, on every machine, with and without the history reader
- [x] 3.2 Questions: answer them over the link, and through T3's own tool where this computer is not paired with itself
- [ ] 3.3 Name both as they are, and stop saying that the agent works while it waits
- [x] 3.4 Sign-ins: show all that T3 shows when an agent asks for a sign-in, a key or a password, on every machine, with and without the history reader, and the same for a machine that a linked T3 asks to connect
- [ ] 3.5 Add the T3 command that answers a question or an approval to rule 4 of `CLAUDE.md`
- [x] 3.6 Questions: say how each one ended, show what was answered, and offer the same answer again when its fate is not known
- [ ] 3.7 Approvals: show whole what the agent wants, with T3's own choices, and answer them over the link
- [ ] 3.8 Both on two real T3 servers, one of each version, and on a phone-sized screen
- [ ] 3.9 Sign-ins: type the answer in Dusk, which hands it to T3 and keeps nothing of it
- [ ] 3.10 Show a machine that T3 asks to connect also on a computer that is not linked to its own T3

## 4. Failed runs

- [x] 4.1 Say that the run failed and why
- [x] 4.2 Give one card for a run that failed and ended with an ask, with the failure said on it
- [x] 4.3 File a card for a failed run on this computer with the history reader, and say on the reader's own cards why the run failed
- [x] 4.4 Never offer a sign-in with one tap when the run failed
- [x] 4.5 Keep one card for a failure without words when its thread is renamed
- [x] 4.6 Give an open card the time and the alert of a newer run that fails in the same words with the history reader too, as the link does
- [x] 4.7 File the card of a report that says FAILED on a run that ended well, over the link too

## 5. Proof

- [ ] 5.1 A day on two real T3 machines with the history reader absent
- [ ] 5.2 The history reader turned off, on and off again on this computer
- [ ] 5.3 The older T3 version, a sleeping machine, a read-only link, two routes, a removed machine, and an update from the earlier version
