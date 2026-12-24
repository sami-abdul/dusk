## 1. Shared contract and server persistence

- [x] 1.1 Add `'dismissed'` to `CommsWaitReason` and `'dismiss'` / `'undismiss'` to `commsActionRequestSchema` in `packages/shared`.
- [x] 1.2 Persist `'dismissed'` suppression in `Store` (`resolveCommsEvent`, `restoreDismissedCommsEvent`, `upsertCommsItem`, `repairOwnMessages`) so dismissed items survive restarts, re-reads of the same messages, later name resolution, and tidying, while reopening on a new waiting message.
- [x] 1.3 Handle `dismiss` and `undismiss` in `handleCommsAction` in `server/src/index.ts` with stale-message guards (`expectedBodyHash`, `expectedEventId`, `expectedLastInboundAt`) and Recent activity audit entries, and add dismissed wording to `server/src/comms/about.ts`.

## 2. Comms UI, Undo, and keyboard shortcut

- [x] 2.1 Add pure helpers in `web/src/lib/comms-people.ts`, dismissed resting wording in `web/src/lib/comms-words.ts`, and widen `api.confirmComms` for `'dismiss'` and `'undismiss'`.
- [x] 2.2 Implement `useDismiss` alongside `useArchive` in `web/src/components/comms/useArchive.ts` with the "Dismissed" toast and working Undo, leaving drafts untouched and advancing as after Archive.
- [x] 2.3 Add the **Dismiss** button to `PersonRow.tsx` (replacing the time on hover/focus on pointer screens) and to `ConversationColumn.tsx` / `ConversationHeader.tsx` on the "Your turn. …" line (including touch screens).
- [x] 2.4 Bind `E` in `useCommsKeys.ts`, update `ShortcutsModal.tsx`, `docs/shortcuts.md`, and `ActivityDrawer.tsx`.

## 3. Verification

- [x] 3.1 Add server and web unit tests covering dismiss, undo, stale-message rejection, persistence across re-reads/renames/own-name repairs/tidying, reopening on a new message, drafts staying untouched, and keyboard shortcut.
- [x] 3.2 Run typechecks, targeted tests, GitHub `dusk/tests`, and browser screenshots on GitHub across 1440x900, 1100x760, and 390x844 in light and dark mode.
