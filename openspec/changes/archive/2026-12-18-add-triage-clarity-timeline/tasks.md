## Tasks

- [x] Archive completed `add-command-inbox-v1` change into living `openspec/specs/command-inbox/spec.md`
- [x] Filter no-op `Needs operator` lines and auto-clean legacy no-op open T3 cards
- [x] Track single-card Command Inbox dispatches in `dispatched_replies` and resolve superseded multi-cycle HQ cards
- [x] Tighten `outbound_draft` classification and migrate matching card fingerprints in place
- [x] Enrich `GET /api/threads/:threadId/messages` with timestamped timeline messages
- [x] Build safe `MarkdownText` component and wire into `InboxView` and `CommsView`
- [x] Add inline `Ask message` / `Thread timeline` toggle with buried-turn divider in `InboxView`
- [x] Add editable draft preview card, queue search + quick filters, and quick-reply chips in `InboxView`
- [x] Add slide-over `ActivityDrawer` accessible from top chrome and `CommandPalette`
- [x] Add unit and integration tests for all new invariants and verify live build + screenshots + PR review loop
