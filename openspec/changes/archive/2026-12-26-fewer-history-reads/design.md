## Context

Measured on the live server for 60 seconds with a browser open: 215 reader processes a minute, about 44 seconds of reader CPU a minute, and the server process itself at 16 to 20 percent. Each start of the reader costs about 0.07 seconds of CPU. The file signature changes on every tick because T3 bumps `threads.updated_at` on every event. Over three minutes with three runs going, the fingerprint below changed once.

## Decisions

- **A fingerprint of what asks depend on, in one read.** Active runs by status, the newest run row, pending, running and waiting request and user-message turn items, assistant turn items still running after their run ended, the newest message outside a running run, the newest user message and their count, and counts and lengths of thread archive, delete, title and settle fields. Every part uses an index T3 keeps, and the read costs about 0.13 seconds of CPU on the 10 GB database. Row numbers stand in for T3's IDs, because the reader masks strings that look like keys. Messages of the last 30 runs that ended count by their newest update, so a final message rewritten after its run ended shows. Rejected: thread `updated_at`, because it changes on every event; tool-call turn items, for the same reason.
- **A failed or incomplete fingerprint read counts as a change.** So does no fingerprint at all, on a T3 without these tables.
- **Reads kept against the fingerprint.** Within the fast watch and the 30-second sync, each query's answer is kept with the fingerprint and the T3 profile it was read under, and reused while both hold, for five minutes at most, or an hour while T3's files did not change. Kept answers are copies, so a caller that changes rows changes only its own. Rejected: keeping the collected result, because the server's own state, such as replies sent and rules, changes between passes.
- **Fresh reads where a person or an event asks.** Every `syncNow` except the 30-second timer's reads fresh: a refresh, an answered card, a reconnect, a tracker or WhatsApp change. The first pass after a start reads fresh because nothing is kept across starts. A changed profile or database file is another key.
- **A browser that connects or reconnects gets one full read.** The event stream's connect starts a forced watch read, which reads past the fingerprint.
- **Any failed read drops what is kept.** One failed read inside a pass means its answers cannot be trusted, so the next tick reads everything, as it does today.
- **Stable query text.** Answers are kept by query text, so the 14-day and 24-hour window starts round down to five minutes, and thread ID lists are sorted. A window can be up to five minutes longer than before.
- **A skipped tick still says T3 changed.** The browser's open thread view refreshes on that event, so a running thread's timeline stays live.
- **At least five minutes after T3 wrote, everything is read again**, for what the fingerprint does not cover: pull request lists, a rename to a title of the same length, edits to old messages.
- **Bigger turn-items batches.** The message-ID budget rises from 22,000 to 50,000 characters and 900 IDs. The query lists the IDs twice, so it stays near 110 KB with 200 thread IDs, inside one argument's 128 KB limit on Linux. Rejected: one query for all IDs, because answers past 1,000 rows split again.

## Without the kit

Without `t3-history`, `t3HistoryAvailable` is false, the fingerprint is never read, and no reader process starts, as before. The server reads a paired T3 over its RPC stream, which pushes changes.
