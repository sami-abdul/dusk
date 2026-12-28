## Context

One more field in the big reading does not work: small models say "not there" without a search. A small question that only looks for one thing found it in every trial, in two steps.

## Decisions

- **The plan names, Dusk brings.** Others wrote part of the text, so the plan gets no tool. Each step is one question with a fixed form of answer. Dusk copies the lines out of the messages itself.
- **Places.** `LookPlace` has `search`, `open` and `named`. The thread is the first one. A place never writes and marks nothing as seen.
- **The thread of a linked computer** is searched with T3's own `orchestration.searchThread`, which lists the messages that hold a word in their order. The same list names the neighbours of a message, which is how Dusk learns what the agent had asked before a reply. A T3 that refuses the method is read back part by part, and is not asked again on that connection.
- **Ending.** No number of steps ends a look. It ends when the plan has the thing, when "not there" holds, or after two steps in a row without anything new. Every passage that the plan names is judged by itself, and lines that nobody can use are cut off. When only such lines were named, the look ends as unclear, and the card stays as it was. A place that breaks makes the look wait.
- **A newer version.** A small plan sometimes takes the first draft it opens. Before Dusk believes a found text, it opens what was written after it with most of the same words, once for each text, and lets the plan choose again. When a later message brings another look, that one begins with the message of the old find and the new ones open, and its end counts, also when it finds nothing. No find reaches a card before that check, whichever way the look ends, and an entry that is opened after a find voids it until the plan names it once more.
- **Numbers.** Lines count from 1 and entries from 5,001, because small plans gave the number of an entry for one of a line. When one still does, Dusk opens that entry and says so.
- **Size.** Searches before the last three keep their words and counts. What was opened stays, until all of it together is longer than 60,000 letters. Then the oldest keep their beginning and can be opened again.
- **A part that could not be read.** A place can say that an entry is `incomplete`. The plan learns it, cannot quote it, and "not there" does not rest on such an entry alone. A search can be `incomplete` too, such as one with more than 600 longer numbers around the one that is meant. The card then says so. A search that a linked T3 did not end, and a message that it names and does not give, make the look wait.
- **Connected tools** join in one list in `server/src/index.ts`. The look itself checks the agreement `looking` before it asks one of them for anything, and a tool that breaks takes only itself out.
- **Passwords.** After a question for an access, the next three replies stay out, as in the readings, and the check for such a question is theirs too. When nobody can say for sure what a reply answers, one rule holds for every kind of thread: under 200 letters it stays out, and a longer one goes without what looks like an access and without each number of four to eight digits. A linked T3 names only neighbours that hold the same letters, so each reply that lacks one of e, i, a and o is of that kind.
- **For whom a text is.** Words out of two messages, a text that greets another first name and all below the head of a mail that was passed on are no text to copy for the person's contact.
- **A thread that is left out.** Dusk asks before each search and each read, on a linked computer from the list that the connection keeps anyway.
- **Kept.** The result lies in a table of its own by thread, ask and item. A later reading that misses the same thing takes it from there.
- **Counting.** Looks have their own stop, 60 an hour and 400 a day, two at a time. It is there against a fault in Dusk, and what does not fit waits.
