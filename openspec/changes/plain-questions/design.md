## Context

A paired machine's threads come in over T3's own connection. `asks.ts` keeps what each thread waits on, `aggregator.ts` decides that from what T3 sent, and `linked-cards.ts` files a card for it. An ask is a request of T3's own, a message with closing lines or a failed run.

## Goals

- Agents that never heard of Dusk get cards for their questions, with no switch and no setup.
- As few cards as possible that ask nothing. A person who is called for nothing twice stops looking.
- No change for agents that write the closing lines.

## Decisions

**The rule reads one message and nothing else.** `readPlainAsk(text)` returns what is asked and whether it is an offer, or null. Everything about the thread, such as whether the agent stopped, is decided where the other asks are decided. So the rule can be held against a list of real endings.

**What a sentence wants decides, not its question mark or its place.** The first version looked for a question mark in the last paragraph. Held against 184 last messages that Claude and Codex wrote on made-up tasks, it found 35 of the 68 that ask: three in four ask without a question mark, and one in five asks in the middle, with a list or reasons after it. So each sentence is read for what it wants: an answer, a yes, something the agent lacks, or a go-ahead it waits for. Code, quotes, links and tables are left out, because their words are not the agent's to the person. The agent itself has to need, wait or go on, so "the form needs your name" is a report about a form.

**Whether the work is done separates an ask from an offer.** "Tell me and I'll add it" is both. A message says at its start whether the asked work is done: "I haven't changed anything yet", or "Fixed." The rule reads that and takes the same words for an ask or for an offer.

**The numbers.** The rule was tuned on one half of the 184 and then counted once on the other, unread half: 22 of 23 asks, 2 of 16 offers taken for asks, none of 29 reports, among the messages whose reading is not in doubt. A part of the list is in the tests.

**No model reads the messages.** The rule reaches what was aimed for, and a model would need a plan before the first card could come. What the rule misses is mostly a sentence that never asks.

**An offer is a card, and a quiet one.** "Want me to add tests as well?" is the most common end of a finished run. It is a question to the person, so it is on the list. The agent is done without the answer, so it gets the low priority, which never alerts.

**The newest message by when it was begun.** T3 can touch an old message again, which changes when it was last updated. It does not change when the agent began it.

**Put away and closed are two things.** While the agent works, nobody knows whether the question still stands. So the ask closes with a note of its own, `working_in_t3`, and opens again by itself when the thread stops at the same message. A person's message and a newer message of the agent close it for good.

**A kind of its own.** Closing lines stay open however much an agent writes after them, because the agent said what it needs. A question in plain words is only as good as its place at the end. The two close by different rules, so the ask store calls it `plain`. A Dusk from before this change that reads such an ask finds no closing lines in its message and closes it.

**Off where the kit is.** The kit tells agents never to end with a question unless they mean it, and to write the lines when they do. Its folder is what says that it is there.

## Risks

- An agent that wakes up by itself after its question, such as when a task in the background ends, writes something newer and closes its own card. The closing lines have no such limit.
- Languages: the question mark counts in all of them. Asks without one are known in English, German, Spanish, French, Japanese, Arabic and Hindi, with fewer ways of asking than in English.
- An offer whose message does not say that the work is done looks like an ask, so it alerts.
