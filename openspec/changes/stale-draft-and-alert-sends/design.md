## Context

Pushes already follow a fresh read of T3 history, but that read is a full pass over many threads. It can run before a change lands, skip a thread outside its window, or fail on one lookup without holding the push. Every lookup by ID also refused IDs outside a short pattern, which real T3 IDs do not fit.

## Decisions

- IDs are quoted as SQL literals, never judged by shape. The reader takes the query as one argument, which Linux caps at 128 KiB, so each watched list is cut at 250 IDs or 58,000 bytes. An ID left out waits for the five-minute read.
- A due alert for a card from this device's T3 checks its thread title and, for a request card, its row, by ID right before the push. Anything but a clean read holds it, and the next sync tries again, since the card stays due.
- A failed request lookup drops the kept answers once, so the next tick reads again. A second failure waits for the normal schedule, so a lookup that keeps failing does not read everything on every tick.
- The draft path is left as it is apart from quoting its ID: changing what blocks a draft needs a question to the person, which is its own change.

## Risks

- One extra read per due alert. Alerts that are not due skip it.
- An ID past the size budget is not watched by the fingerprint and waits for the five-minute read.
