## Context

Sends and pushes already follow a fresh read of T3 history, but that read is a full pass over many threads. It can run before a change lands, skip a thread outside its window, or fail on one lookup without holding the push.

## Decisions

- One check by ID right before each send, not more state. A single SQL statement reads the source message, later user messages and later draft messages of the thread at one point in time, so nothing can land between its parts.
- The check keeps no memory. A retry reads again, so it refuses for as long as T3 says the draft is stale.
- A later draft counts only for the same person and channel, parsed with the same rule the collector uses, so a draft for someone else does not block this one, and a busy or old thread does not either.
- A due alert for a card from this device's T3 checks its thread title and, for a request card, its row, by ID right before the push. Anything but a clean read holds it, and the next sync tries again, since the card stays due.

## Risks

- A busy thread with many later draft messages: the check reads up to 200 of them and treats more as stale.
- One extra read per due alert. Alerts that are not due skip it.
