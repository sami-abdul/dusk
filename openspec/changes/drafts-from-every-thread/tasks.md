## 1. See it first

- [x] 1.1 A part `drafts` of the check on a real T3: a draft on this computer and on a linked machine, with and without a question, then confirm and change
- [x] 1.2 Run it on `main`, without a history reader and with the rig's own, and note what fails. On `4424f4e2`:
  - Without a reader, no draft of either machine reached Comms within 75 seconds, so nothing could be confirmed or changed.
  - With a reader, this computer's drafts were there and no draft of the linked machine was. After a requested change, the old draft and the new one both waited.

## 2. One reading of a draft

- [x] 2.1 `thread-drafts.ts`: the name of a draft, the drafts of a thread that wait, the facts of a card about its draft
- [x] 2.2 The history reader uses it. For a person whose reader works one thing changes: the answer to a requested change takes the place of the old draft
- [x] 2.3 A draft with masked parts keeps the row it has, masked words never replace real ones, and they do not count as a change of the draft
- [x] 2.4 A draft from before the part of its thread that was read goes by the same rules as the others
- [x] 2.5 The question about a draft ends when a newer version takes its place and asks nothing. One about something else stays

## 3. Drafts over the link

- [x] 3.1 The marks of a thread keep who wrote a message, and the text of a person's messages and of drafts
- [x] 3.2 `linked-drafts.ts` files and retires the drafts of each thread, as the sync does for the reader
- [x] 3.3 This computer's drafts change hands with its cards, when the reader stops and when it is back
- [x] 3.4 A machine that is removed or turned off takes its waiting drafts along, and brings them back as they were within 90 days
- [x] 3.5 Memory of the marks measured with 1,000 threads of 10 turns, against what the marks of `main` take:
  - With 400 characters in each message of a person, 22.7 MB against 18.3 MB. With 2,000 characters, 49.9 MB against 28.3 MB.
  - With every text at the limit of 24,000 characters, 394 MB against 128 MB. No real thread looks like that.
- [x] 3.6 Long messages and threads are read in bounded time: over the link the newest 400,000 characters of a thread, and for both ways at most the newest 500 drafts of a thread at once

## 4. Cards and counts

- [x] 4.1 A linked card keeps the facts of its draft
- [x] 4.2 Comms pairs a draft with its card by the draft, whatever the two call the thread
- [x] 4.3 The panel about a person lists the thread of a linked draft once

## 5. Answers

- [x] 5.1 One judgement of what came after a draft, for rows from the reader and from the link
- [x] 5.2 Confirm, change and the question about later activity work over the link
- [x] 5.3 The note goes out over the link under its record's ID, and a second press finds it
- [x] 5.4 A note about a draft leaves the linked question open until the agent answers
- [x] 5.5 A linked draft card in the Inbox confirms and changes the same way

## 6. Proof

- [x] 6.1 Tests on the server and in the page that fail without the change
- [x] 6.2 The check `drafts` passes on both versions of T3, once without any history reader and once with one
- [x] 6.3 Pictures of a linked draft in Comms and in the Inbox, from made-up data

## 7. Each draft with its own words

- [x] 7.1 Two drafts for one person in one message both wait, and their card shows each with its own copy and confirmation and stays until none waits
- [x] 7.2 The drafts of a very long message are read from all of its words, over the link and by the history reader, which reads such a message once more
- [x] 7.3 A draft of which a part is missing ends there, says so, and can be put away but not copied, confirmed or changed. What an older version stored with such a gap is put right
- [x] 7.4 The coverage, Health and the Inbox say when drafts of a very long message could not be read
- [x] 7.5 A draft over the link is judged by the read and by what was seen of the thread before, since T3 leaves messages out and deletes none

## 8. No draft goes away without a word

- [x] 8.1 A draft that waits stays while its message cannot be read whole, when more than 500 wait in its thread, and when T3 adds messages while the reader reads
- [x] 8.2 The second read of a very long message finds it also when the reader masks its ID
- [x] 8.3 A draft ends where the next one begins, also in a list, and a name with no words is no draft. What an older version stored that way is put right
- [x] 8.4 A card closes once the last draft it asks about was replaced, sent or put away
- [x] 8.5 A draft of up to 100,000 characters can be confirmed on its card
- [x] 8.6 The check on a real T3 goes back over a draft, and has a message that is longer than T3 takes in one piece
- [x] 8.7 A draft waits on whenever its message did not come, such as while the agent writes on in it, unless T3 says that the message went
- [x] 8.8 A draft and a question in plain words beside it wait and end together, and what a draft asks makes no card
- [x] 8.9 A message that cannot be read keeps the drafts of its thread as they are, on a linked machine as on this computer
- [x] 8.10 A thread that an agent opened brings no drafts until the person writes there, and then those from their first word on
- [x] 8.11 No draft can be confirmed on a card while a reply to that card is on its way
