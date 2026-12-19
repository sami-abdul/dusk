## 1. Human-Waiting Comms Filter (server)
- [x] 1.1 Add `isAutomatedSender`, `isAutomatedContent`, `isClosingAcknowledgment`, `classifyCommsAttention`, and `conversationKeyForVaultFile` to `server/src/collectors/comms.ts`, and use them in `collectVaultComms` (conversation-keyed ids, newest snapshot wins, `waitReason` set)
- [x] 1.2 Add `conversationKey` and `waitReason` to `CommsItem` in `server/src/types.ts` and `web/src/lib/types.ts`, with additive `conversation_key` and `wait_reason` migrations in `server/src/db.ts`
- [x] 1.3 Update `upsertCommsItem` state inheritance, `pruneSupersededVaultSnapshots` (conversation-key pruning and legacy duplicate collapse), `listComms` (every counted row plus 80 recent), and `countActionableCommsByWorkspace` (strictly inbound `needs_reply`), pass superseded files from `server/src/sync.ts`, and re-apply the rules to stored rows the scan no longer reaches (`reclassifyStoredVaultComms`)
- [x] 1.4 Add Vitest cases in `server/src/__tests__/core.test.ts`: real client and team messages, bots, newsletters, Zoho and OTP alerts, closing acknowledgments, an unanswered question followed by "thanks", duplicate email and cross-day snapshots, calls, `waiting_external`, archived rows, and count-to-list parity

## 2. Dream Soft Design System
- [x] 2.1 Install `@fontsource-variable/geist`, remove `@fontsource-variable/inter` and `@fontsource-variable/mona-sans`, and update `web/src/main.tsx`
- [x] 2.2 Install the `@fluid` components (`input-message`, `message-scroller`, `file-thumbnail`, `chat-message`, `code-block`, `table`, `badge`, `button`, `tabs`, `tooltip`, `dropdown`, `confirmation`, `banner`, `typography`, `fluid-provider`) and alias `pdfjs-dist` to a local stub in `web/vite.config.ts` and `web/tsconfig.json`
- [x] 2.3 Rewrite `web/src/index.css`: Soft Light default and Soft Velvet Charcoal tokens, urgency fills and inks, shadcn semantic mappings, retuned Fluid surface ladder, `.typeset` styles, no radial aura
- [x] 2.4 Update `web/index.html` (light-default pre-paint script, `theme-color`), `web/public/manifest.json`, `web/public/icon.svg` with its two PNG sizes, and `DESIGN.md`
- [x] 2.5 Add `bars` to `web/src/lib/urgency.ts`, build `SignalMeter`, and add `web/src/lib/__tests__/contrast.test.ts` asserting 4.5:1 for every registered text and pill pair in both themes
- [x] 2.6 Rebuild the shell in `web/src/App.tsx`: fog sidebar with Search `⌘K`, 30px navigation rows, rolling counters, workspace switcher, utility footer, inset rounded workspace card, mobile top bar and bottom tab bar, `FluidProvider` at the root

## 3. API Client, Rich Content, and Chat Thread
- [x] 3.1 Extend `web/src/lib/api.ts`: `decideCard`, `uploadFile`, `getThreadMessage`, `getMediaText`, `getThreadMessages(threadId, limit, before)`, and `expectedAskMessageId` on `replyCard` and `takeDefault`
- [x] 3.2 Install `react-markdown` and `remark-gfm`, and build `web/src/components/rich/`: `RichContent`, `MdTable`, `CodeFrame`, `ImageCard`, lazy `Lightbox`, lazy `CsvTable` with `csv.ts`, lazy `HtmlPreview`, `remarkLocalMedia`, `stripClosingBlock`
- [x] 3.3 Re-export `RichContent` as `MarkdownText` from `web/src/components/MarkdownText.tsx` and keep `InlineMarkdown`
- [x] 3.4 Build `web/src/components/chat/`: `ChatThread`, `ChatBubble`, `DatePill`, `Avatar`, grouping and PKT date helpers with unit tests

## 4. Decision Canvas and Composer
- [x] 4.1 Split `InboxView.tsx` into `InboxQueue.tsx` and `CardDetail.tsx` with the three-row layout, header `GlassButtonGroup`, and anchored snooze, priority, and hide popovers; remove the floating dock, the tab pair, "Expand full message", and "Write reply"
- [x] 4.2 Build `useDecisionDraft`, `DecisionRow`, and `DecisionPanel` (per-item control, bulk actions, answered collapse, reply preview, keyboard control) on `POST /api/cards/:id/decide`, with unit tests for draft composition and allowed choices
- [x] 4.3 Upgrade `web/src/hooks/useVoiceRecorder.ts` (`levels`, `elapsedMs`, `cancel`) and build `PromptComposer` on `@fluid/input-message` with uploads, paste, voice bar, push-to-talk, history recall, model menu, lane switch, and the 504 check
- [x] 4.4 Build `DraftConfirmBar` and wire it on outbound draft cards in `CardDetail` and `CommsView`
- [x] 4.5 Add `web/src/lib/key-scope.ts`, yield digit keys to multi-decision cards in `App.tsx`, and update `ShortcutsModal.tsx` and `README.md`

## 5. Comms View
- [x] 5.1 Add `web/src/lib/comms.ts` (`isWaitingOnOperator`, wait-reason labels), make the `badges.ts` fallback strict, and update `web/src/lib/__tests__/badges-urgency.test.ts`
- [x] 5.2 Rework `web/src/components/CommsView.tsx`: default `Waiting on you` tab, `Drafts` and `All` tabs, bubble history, dashed draft bubbles with inline editing, `DraftConfirmBar`, and the revision composer

## 6. Verification
- [x] 6.1 Split bundles in `web/vite.config.ts` (`radix-vendor`, `markdown-vendor`, `fluid-ui`, `glass-ui`, lazy artifacts) and confirm no chunk exceeds 500 kB
- [x] 6.2 Update `scripts/e2e-smoke.mjs` for the light default and dark toggle, the strict Comms badge and tab parity, the always-expanded ask and always-visible composer, per-decision sending, rich content, chat bubbles, and the existing Workstreams, Health, batch, shortcuts, and 390x844 mobile flows
- [x] 6.3 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui`, `openspec validate add-dream-soft-ui-comms-filter-and-t3-ux --strict`, `git diff --check`, and a privacy and secrets grep
- [x] 6.4 Capture and inspect 2x screenshots from synthetic fixtures: Inbox light and dark, artifacts, Comms, Workstreams, Health, and mobile
