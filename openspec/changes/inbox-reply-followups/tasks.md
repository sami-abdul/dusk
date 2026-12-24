## 1. Faults outside the rule

- [x] 1.1 "The agent has finished" only for a closing block that says DONE
- [x] 1.2 A request card that T3 lists again keeps its snooze or stays hidden
- [x] 1.3 A card removed by an action stays removed

## 2. One ID, on the server

- [x] 2.1 Fixed command and message ID per request, stored before the send, for this device and linked machines
- [x] 2.2 A repeat looks for the message by ID, then checks the ask, then sends with the same ID
- [x] 2.3 Every failure says whether the message may have arrived and whether to repeat
- [x] 2.4 Text typed by hand in T3 is never taken for a message of ours
- [x] 2.5 `/reply`, `/decide` and `/take-default` answer a card of a linked machine over its link, and the route for one machine goes
- [x] 2.6 A question back, or an answer to one of several items, leaves the card of a linked machine open
- [x] 2.7 An ask older than the messages T3 returns can be answered in own words
- [x] 2.8 A default is one message in T3, however often and in however many windows it is taken
- [x] 2.9 A draft confirmed on a card of a linked machine is one message in T3 too, and names the draft
- [x] 2.10 An answer goes out only for the words the person read, and an approval or a default only for an ask that T3 still returns
- [x] 2.11 A default is claimed and written down in one step, and the person can send one again that nobody knows about
- [x] 2.12 A refused message leaves the page only once its words are back in the box
- [x] 2.13 An answer names the text its page showed, so one for words that changed is refused also when the page missed the change
- [x] 2.14 The same words from a second window are one message also while the first waits behind a run that goes on
- [x] 2.15 Own words that name their ask go out for an ask that T3 no longer returns
- [x] 2.16 A refused choice comes back with the number of its question after a reload too
- [x] 2.17 An ask counts from when the agent finished it, so one answered in the middle of its run closes, and one that still waits stays
- [x] 2.18 Own words go out, with a quote, also while the agent only uses tools in a later run
- [x] 2.19 A run that T3 calls failed has a card, also when a person wrote to it before it failed

## 3. One place, in the browser

- [x] 3.1 One store for the messages, shared by every window
- [x] 3.2 One loop that sends and repeats, whichever view or card is open
- [x] 3.3 The card's pane on the store; the old queue, unconfirmed record and check-then-retry go
- [x] 3.4 The linked machine's card on the same box and messages, where every answer names the text its page showed
- [ ] 3.5 Text of a closed card moves to the next ask or shows under "Not sent"
- [ ] 3.6 The text in the box shared by every window
- [x] 3.7 The plan, the model and the effort of a linked thread, set in the T3 of its machine from the plans there
- [x] 3.8 A message that waits says that it goes out while Dusk is open in that browser

## 4. Proof

- [ ] 4.1 Browser tests on the real pane for "Go back", a timeout, a moved ask, a reload and two windows
- [x] 4.2 Fifty cards in a row against two real T3 servers
