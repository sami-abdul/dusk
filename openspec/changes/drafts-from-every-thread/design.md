## Context

Two ways bring T3's threads to Dusk. The history reader reads the database of the T3 on this computer, when the computer has such a reader. T3's own connection, "the link", brings the threads of every paired machine, and of this computer once it is paired with itself. The reader's collector turns every draft block of a finished message into a row in Comms, and makes an Inbox card only when that message ends by asking for something. The link so far reads only the lines that close a message.

Confirming a draft posts a note into its thread, under the rules of `draft-confirm-followups` and `draft-later-activity-question`: look for the note of an earlier try, refuse while T3 waits for another answer, ask when something came after the draft, refuse when the draft is not there any more, then send once under an ID made from the record.

## What a draft is, and where it shows

The rule on `main` stays, for both ways:

- Every draft block of a finished message is a row in Comms.
- A card in the Inbox comes only with a message that asks for something. A draft whose message asks nothing stays in Comms alone. Rejected: a card for every draft, because the same thread would then fill the Inbox over the link and not through the reader.

`thread-drafts.ts` holds what was inside the reader's loop: the name of a draft, which drafts of a thread still wait, and the facts a card keeps about its draft. The reader and the link give it the same thing: the thread's messages, oldest first, and what the shared evaluator found in them. The formula of a draft's ID does not change, so stored drafts keep theirs.

## Reading drafts over the link

The link already keeps marks of the last 200 messages of a thread, for its asks. The marks of a person's message and of a message with a draft now keep their text as well, cut as the collector cuts it. A second list of messages was rejected: two lists of one thread can disagree about edits, late reads and removed messages, and the marks already settle those.

`linked-drafts.ts` looks at a thread once T3 has sent its messages, and again when a finished message, the title or the runs changed. It leaves out messages of runs that were rolled back or still wait in the queue, as the reader does. It then asks the shared evaluator what the person answered and what the agent finished, and files and retires rows exactly as the sync does for the reader.

The reader looks at threads of the last 14 days, and at older ones with something open. The link does the same, so an old thread does not fill Comms on the first connection.

A thread's row is named as its card is: by T3's own ID on this computer, with the machine in front elsewhere.

While the history reader works, it brings this computer's drafts, and the link leaves them alone. Once the reader has failed for as long as the cards wait, the link takes over, and the reader takes them back when it reads again.

## One draft, one row

The reader masks what looks like a secret, long links included, and a draft's ID is made of its words. So one draft can get two IDs. Before a draft is filed, the store is asked for a row of the same message, person and channel whose words are the same apart from masked parts. That row's ID is used. Words without a mask replace masked ones and never the other way round, so a draft read over the link can be copied with its real link. The same lookup covers a machine that turned out to be this computer after its threads were filed under the machine's name.

Nothing tries to get around the mask in the reader. Rejected: comparing hashes of single lines, because a short line can stand in two drafts of one message.

## Confirming and changing

The routes stay as they are. What they ask T3 goes one of two ways, by the thread:

- The thread belongs to another machine, or to this computer while no reader works and T3's connection is there: one fresh read of the thread over the link answers all questions. It says whether T3 waits for something else, whether the note of an earlier try is there, whether the draft still stands and what came after it. The note then goes out over the same connection, under the ID of its record.
- Otherwise the reader answers and the note goes as before.

The judgement about what came after a draft is one function with two ways to fetch the rows. When the draft's own message is older than what T3 sends of a thread, the read cannot show it. If the read reaches back past the draft, the message was removed and the answer is no. If not, everything in the read came later and is asked about.

An earlier note is found by its ID, in the messages or as the message that started a run. The `t3` command gives a note an ID of T3's own, so on this computer a note is also looked for by its exact words.

The `t3` command only ever writes to this computer. A machine that cannot be reached means that nothing was sent, that the draft stays, and that Dusk says so.

A note about a draft leaves the thread's question open until the agent answers, over the link as with the reader. A confirmed draft still closes its own card.

## Machines that go

Drafts of a machine that is offline stay. When a person takes a machine out of Connections or turns it off, its waiting drafts leave Comms, because nobody could confirm them. They are filed again when the machine is read again. Drafts a person has confirmed or put away stay as they are, so none comes back twice. Rejected: keeping the rows and hiding them in the view, because every count and every list would need to know about machines.

A thread that is settled, archived or deleted in T3 keeps its rows, as with the reader.

## Inbox

A linked card keeps the same four facts about its draft as a card from the reader, so Comms leaves out of "Drafts" what "Needs you" already shows, also when the two name the thread differently. The card's box for a draft is the one Comms uses, with its person, its channel, "Mark sent" and "Ask for a change". Another change gives linked cards the same view as every other card. This one stays small so that the two fit together.

## Risks

- Memory: marks keep more text. The worst case is measured and written into the tasks.
- An answer to one of two drafts in a thread: see the tasks for how a finished note closes only its own draft.
