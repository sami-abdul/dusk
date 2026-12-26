## 1. A DONE closes only what it answers

- [x] 1.1 Tests that fail on main, for every order of answers and DONEs
- [x] 1.2 The reading of a thread: what a DONE answers, and what it still settles
- [x] 1.3 The reading knows what was closed on the cards, also after a restart
- [x] 1.4 What was written before the first start with this rule is read as before
- [x] 1.5 A sync reads on when more messages came than it reads at once, and the last sync did not see the oldest
- [x] 1.6 The draft of an open question stays with it

## 2. A card opened again by hand stays open

- [x] 2.1 Tests that fail on main, for each step that closes a card
- [x] 2.2 The card keeps the time, from its page, from a batch and from Undo
- [x] 2.3 Every step that closes a card asks for something newer
- [x] 2.4 It can be answered, also in a thread that was settled before

## 3. Linked machines

- [x] 3.1 A later closing block that asks for nothing closes a question by the same rules
- [x] 3.2 A card opened again opens its ask again
- [x] 3.3 The same for the card of a failed run, and for this computer when all its cards come over the connection

## 4. Checks

- [x] 4.1 Both on a real T3, on this computer and on a linked one
- [x] 4.2 The two fixes of the last change that nobody had read are part of the first review round
- [x] 4.3 The texts of the last change say what holds now
