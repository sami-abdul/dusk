## 1. Deadlines and the agent's reason

- [x] 1.1 Read a deadline from the default or a stated deadline, never from a time inside the question
- [x] 1.2 Read a time without a zone in the person's own zone, and keep the zone of a time that names one
- [x] 1.3 Show an item's deadline in the viewer's own time, like the list does
- [x] 1.4 Keep and show the agent's reason for having no default
- [x] 1.5 Read the time of a chat or a mail without a zone on the person's clock, and keep it the same message when its time moves

## 2. One table in code

- [x] 2.1 `cardFace` with a test that walks through every kind
- [ ] 2.2 Names, logos and links: who asks, "Open on GitHub", kinds in plain words
- [x] 2.3 Buttons per kind: one Approve default, Answer, Something else, Not now, Done
- [x] 2.4 No answer rows, reply box or connect tips where they do not fit
- [ ] 2.5 Closing lines never show raw, pictures of one message open as one set
- [x] 2.6 "Open in T3" opens the thread on every device, also for T3 in the browser, or is not there
- [x] 2.7 A card says that its machine is out of reach, since when, and what happens to an answer, in place of "Out of date"

## 3. Alerts

- [x] 3.1 Words of every alert: since when, what it means, the one button
- [x] 3.2 No Done, Hide or Completed on an alert; Check again
- [x] 3.3 The red bar and Health in the words of 3.1. Both were made in `health-tells-the-truth`
- [x] 3.4 A signed-out plan on a computer without the kit: T3 says it over the link, and the card leads to T3's own page
- [x] 3.5 Name the Close button on the offer to connect a machine and the alert about an unnamed plan

## 4. Tracker items

- [ ] 4.1 One list with days in words
- [ ] 4.2 Undo for five seconds, rows that keep their place, a failure that says so

## 5. Hide, rules and priority

- [x] 5.1 Hide once by default, a rule as a second step in words. Made in `inbox-list-and-notices`
- [ ] 5.2 A hidden card names its rule, with Remove rule and Show this card
- [x] 5.3 Reopen wins over the rule
- [ ] 5.4 Priority for this card, with a named switch for later ones

## 6. Answers

- [x] 6.1 A question put off stays open after the agent's DONE
- [x] 6.2 A closed card keeps its question and shows the answer
- [ ] 6.3 An edited draft is reported with the words that were sent

## 7. Model picker and an empty Inbox

- [ ] 7.1 Logos, no "No matching models" without a search (the lane went to `lane-only-where-it-exists`)
- [x] 7.2 An Inbox with no T3 connected says so: the change `inbox-without-t3`

## 8. Proof

- [ ] 8.1 Walk through every kind of card on two real T3 servers and in a browser at three sizes, light and dark, keyboard only
- [ ] 8.2 Mark each finding as fixed or say why not
