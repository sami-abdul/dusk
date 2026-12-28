## Context

One more field in the big reading does not work: small models say "not there" without a search. A small question that only looks for one thing found it in every trial, in two steps.

## Decisions

- **The plan names, Dusk brings.** Others wrote part of the text, so the plan gets no tool. Each step is one question with a fixed form of answer. Dusk copies the lines out of the messages itself.
- **Places.** `LookPlace` has `search`, `open` and `named`. The thread is the first one. A place never writes and marks nothing as seen.
- **The thread of a linked computer** is searched with T3's own `orchestration.searchThread`, which lists the messages that hold a word in their order. The same list names the neighbours of a message, which is how Dusk learns what the agent had asked before a reply. A T3 that refuses the method is read back part by part, and is not asked again on that connection.
- **Ending.** No number of steps ends a look. It ends when the plan has the thing, when "not there" holds, or after two steps in a row without anything new. A place that breaks makes the look wait.
- **Size.** Searches before the last two keep their words and counts. What was opened stays, until all of it together is longer than 60,000 letters. Then the oldest keep their beginning and can be opened again.
- **Kept.** The result lies in a table of its own by thread, ask and item. A later reading that misses the same thing takes it from there.
- **Counting.** Looks have their own stop, 60 an hour and 400 a day, two at a time. It is there against a fault in Dusk, and what does not fit waits.
