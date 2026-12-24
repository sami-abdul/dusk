## Context

A paired machine's threads come in over T3's own connection. `asks.ts` keeps what each thread waits on, `aggregator.ts` decides that from what T3 sent, and `linked-cards.ts` files a card for it. An ask is a request of T3's own, a message with closing lines or a failed run.

## Goals

- Agents that never heard of Dusk get cards for their questions, with no switch and no setup.
- As few cards as possible that ask nothing. A person who is called for nothing twice stops looking.
- No change for agents that write the closing lines.

## Decisions

**The rule reads one message and nothing else.** `readPlainAsk(text)` returns the question and whether it is an offer, or null. Everything about the thread, such as whether the agent stopped, is decided where the other asks are decided. So the rule can be held against a list of real endings.

**Only the end of the message counts.** An agent that waits says so last. A question further up is part of the report, or was answered below. The end is the last paragraph, or what stands right above a list of choices at the end. Code, quotes, links, tables and headings are left out, because a question mark in them is not the agent's.

**An offer is a card, and a quiet one.** "Want me to add tests as well?" is the most common end of a finished run. It is a question to the person, so it is on the list. The agent is done without the answer, so it gets the low priority, which never alerts.

**The newest message by when it was begun.** T3 can touch an old message again, which changes when it was last updated. It does not change when the agent began it.

**Put away and closed are two things.** While the agent works, nobody knows whether the question still stands. So the ask closes with a note of its own, `working_in_t3`, and opens again by itself when the thread stops at the same message. A person's message and a newer message of the agent close it for good.

**A kind of its own.** Closing lines stay open however much an agent writes after them, because the agent said what it needs. A question in plain words is only as good as its place at the end. The two close by different rules, so the ask store calls it `plain`. A Dusk from before this change that reads such an ask finds no closing lines in its message and closes it.

**Off where the kit is.** The kit tells agents never to end with a question unless they mean it, and to write the lines when they do. Its folder is what says that it is there.

## Risks

- An agent that wakes up by itself after its question, such as when a task in the background ends, writes something newer and closes its own card. The closing lines have no such limit.
- Languages other than English: the question mark counts in all of them. The clear asks without one, and offers, are known in English only. An offer in another language alerts.
