# Design: Triage Clarity, Signal Quality, and Inline Thread Timeline

## Signal Quality Invariants

- **No-op filtering:** `isNoOpAsk` rejects empty, `None`, `None right now`, and `No action needed` lines only when the phrase ends at a clause boundary (end of line or punctuation), never matching asks like `"None of the migrations applied"` or `failed_run` cards, and preserving explicit conditional decision markers (`unless`, `if you want`, `confirm`, `approve`, `override`, `reply`, `decide`, `choose`, `pick`, `select`, `press <button>`). When `parseClosingBlock` observes explicit `Needs operator:` lines that all filter out as no-op, the collector emits no card instead of falling back to the first message line.
- **Multi-cycle HQ resolution vs. sibling protection:** Every reply dispatched through `POST /api/cards/:id/reply` or `POST /api/cards/:id/take-default` records `(thread_id, card_id, sha1(normalized_text), dispatched_at)` in `dispatched_replies`. `collectFromT3` matches and consumes those single-card dispatches 1-to-1 within a tight `[-15s, +120s]` window when locating the newest direct human turn in T3 so later direct T3 replies with identical short text are never ignored. `collectFromT3` also scans the full fetched thread window for explicit `DONE` closing blocks (`latestDoneAtByThread`) so completed prior cycles resolve cleanly without dropping unanswered sibling asks during `RUNNING` or status replies.
- **Seamless fingerprint migration:** When `upsertCard` receives a T3 card whose fingerprint changed only because its inferred `kind` changed, it matches `(thread_id, ask_created_at, summary)` and updates the row in place.

## Decision Workspace UX

- **MarkdownText:** Pure React block and inline parser with zero `dangerouslySetInnerHTML`, validating every link through `safeHttpUrl`, supporting info strings and single-line fences with guaranteed forward progress, and preserving source numbering on ordered lists (`<ol start>` and `<li value>`). Pending outbound drafts and WhatsApp threads render verbatim so copyable text matches the displayed text character for character.
- **Thread Timeline:** Loads `GET /api/threads/:threadId/messages?limit=16`, clears stale thread state on card switch and guards async writes with a request nonce, caches per thread with manual refresh, highlights the turn matching `card.askCreatedAt`, and inserts an explicit amber divider when `buriedTurns > 0`.
- **Editable Drafts:** Outbound draft cards with `metadata.draftBody` render an editable textarea above the action row; `Copy draft` copies the edited version without ever sending automatically.
- **Activity Drawer:** Accessible from the top chrome and Command Palette, presenting `snapshot.recentAudit` with action icons, summaries, details, and PKT timestamps.
