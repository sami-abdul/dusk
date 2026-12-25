## Context

Two ways bring T3's threads to Dusk. The history reader reads the database of the T3 on this computer, when the computer has such a reader. T3's own connection, "the link", brings the threads of every paired machine, and of this computer once it is paired with itself. The reader's collector turns every draft block of a finished message into a row in Comms, and makes an Inbox card only when that message ends by asking for something. The link so far reads only the lines that close a message.

Confirming a draft posts a note into its thread, under the rules of `draft-confirm-followups` and `draft-later-activity-question`: look for the note of an earlier try, refuse while T3 waits for another answer, ask when something came after the draft, refuse when the draft is not there any more, then send once under an ID made from the record.

## What a draft is, and where it shows

The rule on `main` stays, for both ways:

- Every draft block of a finished message is a row in Comms.
- A card in the Inbox comes only with a message that asks for something. A draft whose message asks nothing stays in Comms alone. Rejected: a card for every draft, because the same thread would then fill the Inbox over the link and not through the reader.
- Drafts for one person that ask for different things stay side by side. A newer one takes the place of an older one when it asks for the same, when the agent says to use it instead, when it is the first one after the person's own message, or when the person asked for a change of the older one. The last of the four is new, for both ways: the draft that was sent back stayed next to the better one.
- A draft ends where the next one begins. Agents often write several in a list, so a number or other words can stand before the next name. A name with no words below it is no draft. On `main` it took the next name and the words for that person. Rejected: taking a line such as `Used:` right below a name for the end as well, because a draft with such a first line would be gone without a word.
- One message can hold two drafts for one person that ask the same, since an agent writes two and asks which one to send. Both wait. Only a draft of a later message takes the place of an older one. Rejected: the last of the message alone, as on `main`, because the person could then not choose.

`thread-drafts.ts` holds what was inside the reader's loop: the name of a draft, which drafts of a thread still wait, the facts a card keeps about its draft, and what came after a draft. The reader and the link give it the same thing: the thread's messages, oldest first, and what the shared evaluator found in them. The formula of a draft's ID does not change, so stored drafts keep theirs.

So the rules of `draft-confirm-followups` about older versions of a draft hold on a linked machine too. A draft the agent is done with brings no older version back. A draft whose card was answered in other words goes with the agent's next DONE. An older version that somebody was just asked about closes once the time to answer is over. The store keeps a mark for the last rule, and the mark names its thread, because the link looks at one thread at a time.

A question about drafts ends with the last draft of its message. When newer versions take the place of all of them and ask nothing, the card closes, since nobody wants the old ones sent any more. One message can replace them all, or several do it one after the other, and one that was sent or put away counts as dealt with. A card that asks for something else, alone or as well, stays: a question counts as one about the drafts when it speaks of a draft or of sending, or names a person or a channel of theirs, and a message with more questions than drafts asks for something else too. So does the card of a draft that somebody was just asked about, as the draft does. Rejected: moving the old question to the new version, because a card comes only with a message that asks.

Neither way reads the whole of a long thread, so a draft can wait in a message from before the part that was read. The same rules hold for it. Its row keeps a short key of what its message asked, which tells whether a newer one asks the same, and the record of a note tells whether the agent was asked to change it. That record counts once T3 is known to have the note, and over the link not when the person took the note back in T3. A message can be missing for other reasons too: T3 added messages between the reader's list of threads and its read of one, the agent writes on in it, or its thread is older than the steps that T3 keeps, and the reader leaves out a message without one. So every draft whose message did not come waits on, unless T3 says that the message was deleted, cancelled or rolled back. Rejected: naming each reason in the code, because the next one would lose a draft again. On `main` any newer draft for the same person replaced such a draft, also one about something else, and it was lost without a word.

When the note itself lies before that part, a DONE finishes every draft of the thread, as on `main`. Rejected: keeping the drafts the note was not about, because the person may have asked for something else in between, and then they would stay for good.

One difference stays. The newest question of a thread takes the place of the older ones, and on this computer a draft that waits keeps its card all the same (`asks-under-running-and-done`). When an agent writes two drafts and asks about each, a linked thread has a card for the second one, and the first waits under "Drafts" in Comms.

## Reading drafts over the link

The link already keeps marks of the newest messages of a thread, up to 200, for its asks. The marks of a person's message and of a message with a draft now keep their text as well, cut as the collector cuts it. A person's message without words, such as a picture alone, is an answer too. A second list of messages was rejected: two lists of one thread can disagree about edits, late reads and removed messages, and the marks already settle those.

`linked-drafts.ts` looks at a thread once T3 has sent its messages, and again when a finished message, the title or the runs changed. It leaves out messages of runs that were rolled back or still wait in the queue, as the reader does. It then asks the shared evaluator what the person answered and what the agent finished, and files and retires rows exactly as the sync does for the reader. When a draft could not be stored, the next check looks at its thread again.

Both ways read long messages and threads in bounded time. Over the link the drafts of a thread are read from its newest messages, as many as fit in 400,000 characters. A message counts there with 24,000 characters at most, which is what the rules read of a longer one, or with 100,000 when its drafts were read from more than that. What was said before them counts as far back, so a draft there waits until the agent is done. When T3 says that such a message was taken back, or it holds no draft any more, its draft goes by the rules of every other one that is gone. An ordinary thread does not come near this, since the marks hold 200 messages at most. Rejected: leaving out a thread that is too long, because its newest draft is the one a person waits for.

For both ways one look at a thread files at most its newest 500 drafts. Those that wait already stay and still count as waiting, so a thread that is read as it grows keeps all of them, also when a newer one for the same person is about something else. Rejected: putting the oldest away once more than 500 wait, because a draft would then be gone without a word.

In a thread that an agent or a scheduled task opened, a draft is for whoever opened it until the person writes there. The link has such a thread while T3 waits for a person in it, and files none of its drafts. Once the person wrote, both ways read the drafts from their first word on, as they do with asks.

The reader looks at threads of the last 14 days, and at older ones with something open. The link does the same, so an old thread does not fill Comms on the first connection.

A thread's row is named as its card is: by T3's own ID on this computer, with the machine in front elsewhere. A machine can turn out to be this computer after its threads were filed under the machine's name. Those rows, and the notes sent about them, then take the name without the machine. That comes before the cards of its threads are filed, which find their drafts by the thread.

While the history reader works, it brings this computer's drafts, and the link leaves them alone. Once the reader has failed for as long as the cards wait, the link takes over, and the reader takes them back when it reads again.

## Drafts in a very long message

Of a message with more than 24,000 characters the rules read the first 10,000 and the last 13,500, as the cards show it. A draft that was read from those two parts could have the end of another person's draft under its own words, and a draft between them was missed. So the drafts are read from all the words of the message where it comes in, and go along with the shortened text:

- The link has the whole text.
- The history reader brings the two parts, and says how long the message is from its first draft on. It then reads such a message once more, by its thread and the time it was written, since the reader can mask its ID. What it found is kept until the message changes. When that second read fails, the drafts that can be seen are filed, the coverage counts the message, Health and the Inbox say that drafts may be missing, and the next pass tries again. After a restart nothing of the message is known but its two parts. A draft that was found in it before then counts as one that is there, or another draft for the same person would take its place, and nothing would bring it back. Rejected: only keeping the store from putting such a draft away, because it would then not count when a newer one is held against those that wait.

Wherever a part of a message is missing, a draft ends there and says so. Nobody sees all of its words, so it can be read and put away, but it is not copied, confirmed or sent back for a change, on the page or on the server. Its thread in T3 has the rest. Once the message is read whole, the whole draft takes the place of the cut one, in the same row and on the same card. A question whose message is known only in part is not closed by a newer draft, because another draft can stand in the missing part. Drafts and cards that an older version stored with such a gap are put right when the server starts.

Of one message 1,000,000 characters from its first draft on are read for drafts, and 100,000 of one draft. What goes beyond shows as cut off. Rejected: a smaller sum for all drafts of a message and only the start of each after that, because it is more code for messages that no agent writes. Rejected: leaving out a draft with a gap, because it would be gone without a word.

## One draft, one row

The reader masks what looks like a secret, long links included, and a draft's ID is made of its words. So one draft can get two IDs. Before a draft is filed, the store is asked for a row of the same message, person and channel whose words are the same apart from masked parts. That row's ID is used. Words without a mask replace masked ones and never the other way round, so a draft read over the link can be copied with its real link. An answer on the draft's card is checked against T3 the same way, so a masked part does not count as a change.

Nothing tries to get around the mask in the reader. Rejected: comparing hashes of single lines, because a short line can stand in two drafts of one message.

## Confirming and changing

The routes stay as they are. What they ask T3 goes one of two ways, by the thread:

- The thread belongs to another machine, or to this computer while no reader works and T3's connection is there: one fresh read of the thread over the link answers all questions (`thread-read.ts`). It says whether T3 waits for something else, whether the note of an earlier try is there, whether the draft still stands and what came after it. The note then goes out over the same connection, under the ID of its record. Rejected: answering from the marks in memory, because they can be older than what a person just wrote in T3. While a draft is open on the page, the page asks what came after it every 30 seconds, and each time that is one such read. Nothing is read while no draft is open.
- Otherwise the reader answers and the note goes as before.

The judgement about what came after a draft is one function with two ways to fetch the rows. T3 leaves messages out of a long thread, does not say so, and deletes none. So what Dusk saw of the thread before counts together with the read, and a draft whose message is in neither still stands: what came after it is asked about. A draft is refused only when the person went back in the thread to before it, or when its message has other words now. Rejected: refusing it when the read reaches back past it, because T3 also leaves messages out in between.

A draft that the person went back over in T3 is not confirmed any more, but it stays in Comms until the agent writes the next one for the same person or is done, or the person puts it away, as on `main`. Rejected: putting it away as soon as T3 says so, because the page has no place yet that tells why a draft went.

An earlier note is found by its ID, in the messages or as the message that started a run. The `t3` command gives a note an ID of T3's own, so on this computer a note is also looked for by its exact words.

The `t3` command only ever writes to this computer. A machine that cannot be reached means that nothing was sent, that the draft stays, and that Dusk says so.

A draft has one way to be confirmed, also from its card in the Inbox: the route for cards hands it to the one for Comms, so a press in each place is one note. The confirmation closes the draft's own card. The note that a draft was sent takes no files and no choice of lane, so a request from the card that brings one is refused and nothing goes out.

A note about a draft leaves the thread's question open until the agent answers, over the link as with the reader. Its record names that question. When the agent then says that it is done with that draft, a card that holds another draft nobody answered stays, as with the reader.

A machine whose sign-in allows reading but not writing still says what came after a draft. The note is refused with the words Dusk has for that.

## Machines that go

Drafts of a machine that is offline stay. When a person takes a machine out of Connections or turns it off, its waiting drafts leave Comms, because nobody could confirm them. Rejected: keeping the rows and hiding them in the view, because every count and every list would need to know about machines.

They are put aside in a table of their own and come back as they were once the machine is turned on or paired again, before anything new is read from it. Rejected: filing them again from the threads. By then a thread can be older than 14 days, or T3 no longer sends the message, and the draft would be lost. And a question about two drafts would close, because the second one is missing when the first is done.

Drafts a person has confirmed or put away stay as they are, so none comes back twice. That holds also when the machine was turned off while the note went out, and T3 still said that it has it. After 90 days without their machine, drafts are forgotten.

This computer's drafts stay as long as the history reader reads them, whatever Connections says, and one read that fails takes none away: they leave once the link would take the threads over. If the reader had stopped when they left, the first sync that reads again brings them back. A draft that is away still counts as known, so words with a mask do not take the place of its real ones then either.

A thread that is settled, archived or deleted in T3 keeps its rows, as with the reader.

## Inbox

A linked card keeps the same facts about its drafts as a card from the reader: the person, the channel and the words of the first, and the names of all when its message holds several. So Comms leaves out of "Drafts" what "Needs you" already shows, also when the two name the thread differently.

The card shows its drafts one by one below the question, in the order they were written, each in the box that Comms has for it: copy it, ask for a change, and slide once it is sent. A card of this computer's reader does the same when its message holds several drafts or one that is cut off. With one whole draft it keeps the bubble in which that can be edited.

A card with several drafts stays until none of them waits, so confirming one leaves it for the others. A reply on the card in other words is for all of them, and so is marking it as done or hiding it. A DONE of the agent closes it only when it answers the question (`done-closes-what-it-answers`). Rejected: closing it with the first draft, because the others would lose their question although nobody answered it.

## Risks

- Memory: marks keep more text. The worst case is measured and written into the tasks. Of a very long message with a draft the marks keep what the rules read and its drafts, and all of it only when it closes with a question or a report, as before.
- T3's connection looks at the 75 newest items of a thread, where each message is one and so is each use of a tool, and the reader looks at up to 500 messages. A draft from the middle of a long turn that ended while Dusk was not running can be out of the link's sight, and is then not filed. One that was filed stays in Comms.
- Two drafts for one person in one message that differ only in a part which the history reader masks have the same words there, so Comms shows one of them until the link reads the thread.
