# Design: Triage Clarity, Signal Quality, and Inline Thread Timeline

## Signal Quality Invariants

- **No-op filtering:** `isNoOpAsk` rejects empty, `None`, `None right now`, and `No action needed` lines unless they include an explicit conditional decision marker (`unless`, `if you want`, `confirm`, `approve`, `override`, `reply`, `decide`, `press <button>`). When `parseClosingBlock` observes explicit `Needs operator:` lines that all filter out as no-op, the collector emits no card instead of falling back to the first message line.
- **Multi-cycle HQ resolution vs. sibling protection:** Every reply dispatched through `POST /api/cards/:id/reply` or `POST /api/cards/:id/take-default` records `(thread_id, card_id, sha1(normalized_text))` in `dispatched_replies`. `collectFromT3` ignores those single-card dispatches when locating the newest direct human turn in T3. Once a direct human turn is followed by a completed agent closing block (or a second direct human turn), `supersededBeforeByThread` resolves asks from before that turn while preserving every open ask inside the current cycle.
- **Seamless fingerprint migration:** When `upsertCard` receives a T3 card whose fingerprint changed only because its inferred `kind` changed, it matches `(thread_id, ask_created_at, summary)` and updates the row in place.

## Decision Workspace UX

- **MarkdownText:** Pure React block and inline parser with zero `dangerouslySetInnerHTML`, validating every link through `safeHttpUrl`.
- **Thread Timeline:** Loads `GET /api/threads/:threadId/messages?limit=16`, caches per thread with manual refresh, highlights the turn matching `card.askCreatedAt`, and inserts an explicit amber divider when `buriedTurns > 0`.
- **Editable Drafts:** Outbound draft cards with `metadata.draftBody` render an editable textarea above the action row; `Copy draft` copies the edited version without ever sending automatically.
- **Activity Drawer:** Accessible from the top chrome and Command Palette, presenting `snapshot.recentAudit` with action icons, summaries, details, and PKT timestamps.
