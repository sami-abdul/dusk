## Context

One more field in the big reading does not work: small models say "not there" without a search. A small question that only looks for one thing found it in every trial, in two steps.

## Decisions

- **The plan names, Dusk brings.** Others wrote part of the text, so the plan gets no tool. Each step is one question with a fixed form of answer. Dusk copies the lines out of the messages itself.
- **Places.** `LookPlace` has `search`, `open` and `named`. The thread is the first one. A place never writes and marks nothing as seen.
- **The thread of a linked computer** is searched with T3's own `orchestration.searchThread`, which lists the messages that hold a word in their order. The same list names the neighbours of a message, which is how Dusk learns what the agent had asked before a reply. A T3 that refuses the method is read back part by part, and is not asked again on that connection.
- **Ending.** No number of steps ends a look. It ends when the plan has the thing, when "not there" holds, or after two steps in a row without anything new. A place that breaks makes the look wait.
- **A newer version.** A small plan sometimes takes the first draft it opens. Before Dusk believes a found text, it opens what was written after it with most of the same words, once for each text, and lets the plan choose again.
- **Numbers.** Lines count from 1 and entries from 5,001, because small plans gave the number of an entry for one of a line. When one still does, Dusk opens that entry and says so.
- **Size.** Searches before the last three keep their words and counts. What was opened stays, until all of it together is longer than 60,000 letters. Then the oldest keep their beginning and can be opened again.
- **A part that could not be read.** A place can say that an entry is `incomplete`. The plan learns it, cannot quote it, and "not there" does not rest on such an entry alone.
- **Connected tools** join in one list in `server/src/index.ts`. The look itself checks the agreement `looking` before it asks one of them for anything, and a tool that breaks takes only itself out.
- **Passwords.** After a question for an access, the next three replies stay out, as in the readings, and the check for such a question is theirs too. A linked T3 names only neighbours that hold the same letters, so a short reply without enough common letters stays out as well.
- **Kept.** The result lies in a table of its own by thread, ask and item. A later reading that misses the same thing takes it from there.
- **Counting.** Looks have their own stop, 60 an hour and 400 a day, two at a time. It is there against a fault in Dusk, and what does not fit waits.
