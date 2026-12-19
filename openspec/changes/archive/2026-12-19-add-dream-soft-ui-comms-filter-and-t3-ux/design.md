# Technical Design: Dream Soft UI, Human-Waiting Comms Filter, Decision Canvas, Composer, Rich Artifacts, and Chat Bubbles

## Context
Command Inbox is a local-first decision inbox for one operator. This change replaces the Nocturne look with the Dream soft system, makes the Comms badge mean "a person is waiting for my response", and rebuilds the Inbox detail around the question, the per-item decisions, and a composer that behaves like T3's. The server already exposes `POST /api/cards/:id/decide`, `POST /api/uploads`, `GET /api/media`, `GET /api/media/text`, and `GET /api/threads/:threadId/messages/:messageId`. Server work in this change is limited to comms classification, comms identity, and the actionable count.

## Goals / Non-Goals
- Goals: one calm visual system in two themes; a Comms badge that never fires for bots, acknowledgments, calls, or duplicate snapshots; the exact ask and the exact default visible without a click; one choice per decision item; rich rendering of what agents actually send; every JavaScript chunk under 500 kB.
- Non-Goals: sending to external people, writing to T3's database, a syntax highlighter, PDF page rendering, restructuring Workstreams or Health.

## Decisions

### 1. Dream soft tokens, light by default
- Theme resolution order stays `?theme=dark|light` -> saved choice -> default. The default becomes **light**. The saved choice moves to a new key, `localStorage['command-inbox-theme-v2']`: the old key holds `dark` for every operator who ran Nocturne, where dark was the default and not a choice, so reading it would keep them all on dark. A choice made after this change is kept. `<meta name="theme-color">` is `#F7F5F0` in light and `#1A1C1F` in dark, set by the pre-paint script in `web/index.html` and kept in step by `App.tsx`.
- Soft Light: `--canvas #F7F5F0`, `--rail #F6F5F2`, `--surface #FEFEFE`, `--surface-raised #FFFFFF`, `--surface-subtle #F4F4F7`, `--selected #EAEEF7`, `--hairline rgba(17,25,48,0.075)`, `--hairline-strong rgba(17,25,48,0.13)`, `--ink #12182A`, `--ink-secondary #4A5266`, `--ink-muted #767E94`.
- Soft Velvet Charcoal: `--canvas #1A1C1F`, `--rail #202226`, `--surface #24262A`, `--surface-raised #2C2F34`, `--surface-subtle #1F2125`, `--selected #30333A`, `--hairline rgba(255,255,255,0.09)`, `--hairline-strong rgba(255,255,255,0.16)`, `--ink #EDEEF0`, `--ink-secondary #B4B8C0`, `--ink-muted #848993`.
- `--ink-muted` is the given value for decoration and large text. Small text that must pass AA uses `--ink-secondary` or `--ink-tertiary`, a quieter text colour derived for each theme (`#5E6577` light, `#A8ACB4` dark).
- The radial aura behind the page is removed. Depth comes from the inset shell, hairlines, and the Fluid surface and shadow ladder (`--surface-1..8`, `--shadow-1..8`), retuned to the Dream neutrals in both themes.
- The Fluid components use shadcn semantic utilities (`bg-muted`, `text-muted-foreground`, `border-border`, `bg-primary`, `bg-accent`). `index.css` maps those theme keys onto Dream tokens inside `@theme inline`. The app's own accent is named `--brand` (with `--brand-ink` and `--brand-soft`), and the shadcn `accent` utility maps to the selection surface through `--color-accent`, so the two never collide.
- Primary buttons are ink on light and near-white on dark, as in the reference. The brand accent is a calm slate-indigo used for selection, links, and focus.
- Alternative rejected: keeping Nocturne as a third theme. Three palettes triple the contrast matrix for no stated need.

### 2. Fonts
- `@fontsource-variable/geist` for UI, body, and headings, and the existing `@fontsource-variable/geist-mono` for counters, timestamps, and code. `@fontsource-variable/inter` and `@fontsource-variable/mona-sans` are removed.
- Geist Variable carries the `wght` axis and no `opsz` axis. The Fluid weight tokens set both, the browser ignores the missing axis, and the ghost-span pattern already reserves the heavier width, so weight changes still cause no reflow. `stack.mjs` reports "Inter not found" as a note, not a failure.

### 3. Inset app shell (`ha-shell`)
- Desktop: `ha-shell` is a row on `--canvas`. The sidebar (`--rail`, 236px) holds the brand row, a Search field that opens the command palette (`⌘K`), four 30px navigation rows with right-aligned `GlassCounter` pills, a `Workspace` group with one row per workspace, and a footer with Activity, Sync, Theme, and Shortcuts controls. One fluid hover highlight serves the whole list.
- The main workspace is one inset container: `rounded-2xl border border-[var(--hairline)] bg-[var(--surface)]` with 8px of canvas around it. Each view owns its header inside that container. The page-level top bar is removed.
- Mobile (below `md`): the sidebar becomes a compact top bar (brand, Search, utilities) and a bottom tab bar with the same four destinations and counters. The workspace card runs edge to edge. No horizontal overflow at 390px.
- The health alert strip stays, shown only when `counts.healthIssues > 0`, above the shell.

### 4. Urgency palette and the 4-bar signal meter
| Level | Light fill / ink | Dark fill / ink | Bars | Extra |
|---|---|---|---|---|
| Urgent | `#EE6018` / `#D93848` | `#FF6B4A` / `#FF6E7F` | 4 | `Urgent` badge, soft tint wash |
| High or due soon | `#D97706` | `#F0A84B` | 3 | due chip |
| Normal | `#4E6FA8` | `#7FA6E0` | 2 | |
| Low | muted gray | muted gray | 1 | |
| Answered | `#2E8540` | `#6DCB84` | | emerald tick |
- Fill colors paint non-text marks (bars, dots, borders) and need 3:1. Text and pill labels use a separate `-ink` token per level that is derived to pass 4.5:1 on the surface it sits on, including the tint wash. Where the given fill fails as text, only the ink token is darkened or lightened, and the fill stays as given.
- `getUrgencyStyle` gains `bars: 1 | 2 | 3 | 4`. `SignalMeter` draws four rounded bars of rising height, the lit ones in the level's fill and the rest in `--hairline-strong`, with an `aria-label` such as "Urgent, 4 of 4".
- `web/src/lib/__tests__/contrast.test.ts` parses both token blocks from `index.css`, resolves `color-mix` and alpha over the surface, and asserts each registered foreground and background pair is at least 4.5:1.

### 5. Fluid Functionalism components
- Installed with `npx shadcn@latest add @fluid/<name>` through the `@fluid` registry in `web/components.json`. The radix flavor is used throughout. Installed files stay stock so `--overwrite` updates remain clean.
- Roles: `InputMessage` is the composer field. `MessageScroller` owns thread scrolling. `ChatMessage` supplies the entrance motion for bubbles. `CodeBlock` renders code. `Table` renders Markdown and CSV tables. `Badge`, `Button`, `Tabs`, `Tooltip`, `Dropdown`, and `Banner` replace hand-built pills, buttons, tab strips, title tooltips, menus, and inline notices. `Confirmation` is installed beside `Banner` and has no caller yet: the app's confirmations are the decision rows, the hide dialog, and the slide gate. `.typeset` styles rendered Markdown. `FluidProvider` sets shape and size once at the root.
- Liquid Glass stays where it already carries meaning: `GlassCounter` for rail counters, `GlassButtonGroup` for the card actions, `GlassActionButton` for `Take all defaults`, `GlassSlideToConfirm` for the outbound confirm gate, `GlassTabs` for the workspace filter on phones, and `GlassToaster` for toasts. The desktop workspace filter is a radio group in the sidebar, and the status filters are Fluid `Tabs`.
- `@fluid/file-thumbnail` imports `pdfjs-dist` lazily and points its worker at a public CDN. Command Inbox is local-first and must not fetch code from a third party at runtime, and the worker file alone is over 1 MB. `vite.config.ts` and `tsconfig.json` alias `pdfjs-dist` to a 20-line local stub that rejects, and the stock component already falls back to its document glyph when PDF rendering fails. PDF attachments still upload and send. Alternative rejected: editing the installed component, which would break stock updates.
- Bundle: `manualChunks` adds `radix-vendor`, `markdown-vendor`, `fluid-ui`, and `glass-ui`. `CsvTable`, `Lightbox`, and `HtmlPreview` load through `React.lazy`. The build must print no chunk over 500 kB.

### 6. Human-waiting Comms filter
The badge answers one question: is a client or team member waiting for the operator's response.

**Classification** (`classifyCommsAttention` in `server/src/collectors/comms.ts`, pure and unit-tested). The first matching rule wins:
1. Channel `Calls` -> `inbound` / `waiting`, reason `call`.
2. Last message is the operator's -> `waiting_external` / `waiting`, reason `operator_replied`.
3. Automated sender or automated content -> `inbound` / `waiting`, reason `automated`.
4. Every message since the operator last spoke is a closing acknowledgment -> `inbound` / `waiting`, reason `acknowledged`.
5. Otherwise -> `inbound` / `needs_reply`.

**Automated detection** (`isAutomatedSender`, `isAutomatedContent`):
- Address or name contains `noreply`, `no-reply`, `no_reply`, `donotreply`, `do-not-reply`, `mailer-daemon`, or `automated`.
- Mailbox local part is one of `postmaster`, `notifications`, `notification`, `notify`, `alerts`, `alert`, `billing`, `receipts`, `receipt`, `invoices`, `updates`, `newsletter`, `news`, `digest`, `marketing`, `bounce`, `bounces`, `system`, `calendar-notification`, with an optional `+tag` or dotted suffix.
- Bare display name of a known notification service (GitHub, Linear, Stripe, Vercel, AWS, Amazon Web Services, Google, Google Calendar, Google Workspace, Zoho, Zoho Mail, Zoho Accounts), optionally followed by words such as "Notifications" or "Alerts". A human with an address at one of these companies is not matched, because the rule needs the bare service name or an automated mailbox.
- Subject marks a one-time code, verification, security or sign-in alert, password reset, digest, or calendar notice (`Invitation:`, `Accepted:`, `Declined:`, `Updated invitation:`, `Canceled event:`).
- Email and Missive bodies containing `unsubscribe`, `manage preferences`, `do not reply`, `view in browser`, or "this is an automated message". WhatsApp bodies are not scanned for these phrases, because a person can say them.
- Receipts and invoices are matched by sender only. A client asking a question about an invoice must still count.

**Closing acknowledgment** (`isClosingAcknowledgment`): the text has no question mark, is at most 60 characters after trimming a sign-off, and consists only of acknowledgment phrases (`ok`, `okay`, `k`, `thanks`, `thank you`, `thx`, `got it`, `sounds good`, `noted`, `great`, `cool`, `perfect`, `will do`, `sure`, `np`, close variants, and `👍 🙏 👌 ✅`), optional fillers, and "thanks for the update" style tails. The whole run of inbound messages after the operator's last message must qualify, so "Can you also add X?" followed by "thanks" still needs a reply.

**Conversation identity** (`conversationKeyForVaultFile`):
- WhatsApp: `whatsapp:<slug>` where the slug is the filename without the leading date. Daily log files of one chat are one conversation, and the newest day decides the state. This removes the stale "needs reply" row left behind when the operator answers the next day.
- Missive: `missive:<slug>` without the leading date and the trailing snapshot clock.
- Email: `email:<feed slug>:<normalized subject>`, with `Re:`, `Fwd:`, and `Fw:` prefixes stripped. Without a subject it falls back to `email:<feed slug>:from:<sender>`, then to `email:<feed slug>`. Two different threads in one feed no longer hide each other, and one thread snapshotted many times is one row.
- Calls and any other file keep the existing filename key, so their row ids do not change.
- Within a conversation the newest file wins by filename date, then snapshot clock, then mtime. An empty or mid-write newest snapshot still falls back to the previous valid one.
- Row id is `comm_<sha1(conversationKey)>`. `comms_items` gains `conversation_key` and `wait_reason` columns through additive migrations.

**Store**:
- `upsertCommsItem` keeps `approved` and `archived` states as today, and inherits them from a prior row with the same conversation key when the id changed.
- `pruneSupersededVaultSnapshots` deletes any vault row that shares a conversation key or legacy dedupe key with an active item under a different id, then collapses leftover groups of stored vault rows that share one conversation key to the newest row. A conversation with a single row is never deleted, in or out of the scan window.
- `countActionableCommsByWorkspace` is `SELECT workspace, COUNT(*) FROM comms_items WHERE direction = 'inbound' AND state = 'needs_reply' GROUP BY workspace`. Pending drafts are not counted. They appear under the `Drafts` tab and, when the agent asked for approval, as an `outbound_draft` card in Needs You.
- `listComms` returns every counted row plus the 80 most recent other rows, so the default tab can always show what the badge counts.

**Web parity**: `web/src/lib/comms.ts` exports `isWaitingOnOperator(item)`. The `badges.ts` fallback and the `Waiting on you` tab both call it, and a unit test asserts that the tab list length equals the badge count for the same snapshot and workspace filter.

- Alternative rejected: expiring old `needs_reply` rows by age. A person who wrote three weeks ago is still waiting. They stay visible and the operator can archive them.

### 7. Inbox detail canvas
- `InboxView.tsx` keeps data flow, selection, batch triage, and shortcuts. `InboxQueue.tsx` renders the queue. `CardDetail.tsx` renders the detail as a flex column with three rows that never overlap:
  1. Header, 48px: back button on mobile, kind icon, thread title, signal meter, due chip, and a `GlassButtonGroup` with `Done`, `Snooze`, `Priority`, `Hide`.
  2. Thread: `MessageScroller` around `ChatThread`.
  3. Dock: `DecisionPanel`, then `DraftConfirmBar` on outbound drafts, then `PromptComposer`.
- Snooze, priority, and hide open as anchored popovers from the header group, not as floating panels over the dock.
- Removed: the floating bottom dock, the "Ask message / Thread timeline" tabs, "Expand full message", and the hidden "Write reply" button.

### 8. Ask bubble
- The ask is the thread message whose id equals `card.askMessageId`. Without an id, it is the agent message closest to `card.askCreatedAt`. If it is outside the loaded page it is fetched with `GET /api/threads/:threadId/messages/:messageId`. If the thread cannot be read, the card body is rendered as the ask.
- It takes the full column width, carries a soft border in the card's urgency color, never clamps, and is scrolled into view when the card opens.
- `stripClosingBlock` removes the trailing `NEEDS YOU` or `FAILED` block when it sits outside code fences, because the decision matrix shows the same items in structured form.

### 9. Decision matrix
- `useDecisionDraft(card)` holds `{ items: { choice, overrideText }[], note, lane }` in `sessionStorage` under `ci.draft.<cardId>`, keyed to `askMessageId` so a superseded ask drops the stale draft.
- Each `DecisionRow` shows `item.ask` verbatim, then `Agent will: <defaultAction>`, or `Agent will, once you approve: <defaultAction>` when the default cannot be undone, or `No default. Agent waits.` when `hasDefault` is false.
- Control per row: `Use default` (reversible with a default) or `Approve` (irreversible with a default), `Override` with an inline auto-growing input, and `Hold`. `auth_grant` cards offer `Done on my side` in place of the default. Choices the server would reject are not offered.
- `Take all defaults` (`GlassActionButton`) appears when every pending item is reversible and has a default, and sends at once. `Use N safe defaults` appears on mixed cards and only selects those rows.
- Answered items collapse to one line with an emerald tick and reopen on click.
- Every request sends `expectedAskMessageId: card.askMessageId ?? null`. `default` and `approve` also send `expectedDefaultAction: item.defaultAction`, so a default that changed under the operator is refused by the server.
- A popover next to the send control shows the exact text that will be sent and a label such as `Sends 2 answers + note`.
- Keys outside text fields: `1`-`9` focus a row, `D` / `O` / `H` set the focused row to default (or approve), override, or hold, and `⇧D` selects every safe default without sending. Digits belong to the decision list only while the open card has two or more pending rows. Otherwise `1`-`4` keep switching views. `web/src/lib/key-scope.ts` carries that flag between `CardDetail` and `App`.
- Outbound draft cards do not show the matrix. Their path is the draft bubble, `DraftConfirmBar`, and the composer for revision requests.

### 10. Prompt composer
- `PromptComposer` wraps `InputMessage` with controlled `value`, `files`, and `history`. It is always rendered for an open card and is never focused by card selection, so `J` and `K` keep working. `R` or `/` focuses it and `Esc` blurs it.
- `Enter` sends with the IME guard, `Shift+Enter` adds a line, `⌘↵` or `Ctrl+↵` sends from anywhere including override inputs, and `↑` on the first line recalls earlier replies kept in `sessionStorage`.
- Files arrive by picker, drop, or clipboard paste (`textareaProps.onPaste`), upload through `POST /api/uploads`, and show as thumbnail tiles with remove buttons. Sending is blocked while an upload is in flight and a failed upload is named with a retry.
- `useVoiceRecorder` adds an `AnalyserNode` with a 48-value RMS `levels` ring, `elapsedMs`, and `cancel()`. A voice bar shows the meter, the time, cancel, and stop. Hold `Space` is push-to-talk. Transcribed text is inserted at the caret and never sent automatically.
- The model menu (`Dropdown`) lists the serving subscriptions and their models, applies through `POST /api/threads/:threadId/configure`, and offers Undo in a toast. The lane switch (`min` or `max`) is staged and travels as the `lane` field of the reply, because `POST /api/threads/:threadId/lane` would spend a turn.
- On a 504 from reply or decide the composer keeps the draft, refetches the thread, and looks for the dispatched text. Found means sent. Not found offers `Check again` and `Retry`, so a slow dispatch is never sent twice blindly.
- `DraftConfirmBar` (`Copy for <channel>` plus `GlassSlideToConfirm`) sits above the composer on outbound draft cards. Nothing is sent to an external person by the app.

### 11. Rich content
- `RichContent` uses `react-markdown` with `remark-gfm`. `rehype-raw` is not installed, so HTML in a message is never injected into the page.
- `MdTable`: `@fluid/table` with a sticky header, right-aligned numeric columns, horizontal scroll, and `Copy as CSV` / `Copy as Markdown`.
- `CsvTable` (lazy): an RFC 4180 parser with delimiter sniffing, search, tri-state sort, 50 rows per page, a `Table / Raw` toggle, copy, and download. Used for fenced `csv` / `tsv` blocks and for local `.csv` / `.tsv` paths read through `/api/media/text`.
- `ImageCard` and `Lightbox` (lazy portal): local image paths load through `/api/media?path=`. Two or more consecutive images form a grid. The lightbox has a checker background, a footer with natural dimensions, zoom and pan, and `←` / `→`, `0`, `1`, `Esc`. Remote images show a labelled placeholder and load only on click, so a tracking pixel in a message cannot fire by itself.
- `CodeFrame`: `@fluid/code-block` with a language label, copy, a height cap, and tinted added and removed lines for diffs.
- `HtmlPreview` (lazy): `Code / Preview` tabs. Preview is `<iframe sandbox="" srcDoc>` with scripts off. `Run scripts` switches to `sandbox="allow-scripts"` and prepends a CSP with `connect-src 'none'`. Width switch `390 / 768 / Full`.
- `remarkLocalMedia` turns absolute local paths with image, CSV, TSV, or HTML extensions into the matching artifact. The server's media root allowlist still decides what can be read, and a refused path renders as a quiet chip.
- `MarkdownText.tsx` keeps exporting `MarkdownText` (now `RichContent`) and `InlineMarkdown`, so other views need no change.

### 12. Chat thread
- `ChatThread` takes normalized `{ id, side, sender, sentAt, text, status, variant }` items and is shared by `CardDetail` and `CommsView`.
- Left is the agent or contact: surface bubble with a 24px foot avatar (initials and a channel glyph). Right is the operator: tinted bubble with a delivery tick (`Clock` pending, `Check` sent, `CheckCheck` landed).
- Messages from one sender within five minutes group. Radii are `[18,18,18,5]` for a single or first bubble, `[5,18,18,5]` in the middle, `[5,18,18,18]` for the last, mirrored on the right. Bubbles with a table, code, or image widen to the column.
- Sticky date pills use PKT: `Today`, `Yesterday`, then `17 Dec`.
- History longer than 14 lines clamps with `Show more`. A message flagged `truncated` fetches its full text on demand. The ask never clamps.
- `CommsView` defaults to `Waiting on you`, renders `messages` as bubbles, and shows a pending draft as a right-aligned dashed `Draft, not sent` bubble with inline editing, `DraftConfirmBar`, and a revision composer when the draft has a thread.

### 13. Decisions taken during the build
These settle points the sections above left open. Each names what was rejected.

- **Root font size.** The root stays at the browser's 16px and the 13px reading size sits on `body`. Rejected: a 13px root, which shrank every `rem` in the Fluid and Liquid Glass components to 81% and put the 48px header at 39px.
- **Sensitive items.** The server marks each decision item `sensitive` with the rule the decide endpoint enforces (`isDecisionItemSensitive`), and the client offers no one-tap default on such an item. `auth_grant` cards and sensitive items offer `Done on my side`. Rejected: guessing sensitivity in the client from the card kind alone.
- **Free text and selections.** A typed reply with no selection goes through `POST /api/cards/:id/reply` with `markDone: true`. Any selection goes through `decide`, `Take all defaults` included. Rejected: quick-reply chips, which the decision rows replace.
- **Closed cards.** The reply field is disabled on a card that is not open and a bar offers `Reopen`. Rejected: hiding the field, which moves the layout.
- **Where a card opens.** At its ask, with the message before it in view, and the room above the ask is measured from the day pill. The card conversation does not follow the end of the thread. Rejected: opening at the newest message, which hides a long ask.
- **Day pills.** A pill rides the top while the reader scrolls and fades 900 ms after they stop. A scroll the app makes does not raise it, so a card opens with no pill on a message. Rejected: a pill that is always stuck, which sits on the first line of text.
- **Decision list size.** The list folds, takes two columns from 42rem, and is capped at `min(38dvh, 340px)` so the conversation keeps room. On a 900px screen with four open decisions the conversation gets about 370px.
- **Digit keys.** A digit's pending row focus is withdrawn when a choice key follows before the next frame, so the row never takes the caret out of an override field.
- **Toasts.** Bottom-left on desktop and top-centre on phones. Rejected: top-right, which covered the card's action group, and bottom-right, which covered the send button.
- **Composer on a narrow column.** Under 26rem the model pill drops the `claude-` prefix and the lane pill drops the word "lane", so the control row never wraps. The full model id stays in the menu and in the `aria-label`.
- **Text fields that grow.** `useAutoHeight` fits a field again when its width changes. A draft laid out behind the queue on a phone measured as empty and stayed shut when the card opened.
- **Draft bar.** The slide gate gets a 200px box of its own. It fills its parent and lays its label over the track, so beside the copy button it shrank and cut the label short.
- **Draft cards.** The ask bubble drops the draft block that the draft bubble already shows.
- **Comms.** Tabs are `Waiting on you`, `Drafts`, `All`. A pending draft whose thread has an open draft card is left out of `Drafts` and shown under `All` as "In Needs you". Channel chips and a cleaned subject and preview keep each row to what a person wrote.
- **Workstream cards on phones.** The title column asks for 14rem before it shares a line, so the actions drop under it, and the meta line and pull request chips wrap as whole parts with no stray separator.
- **Shortcut guide.** Two stacks that list keys as they are bound, exported as `SHORTCUT_GROUPS` and mirrored in the README. Rejected: CSS columns, which pushed the last group out of view.
- **Batch bar.** An even two-by-two grid, since four buttons do not fit one line of the 360px queue column.
- **Tab focus ring.** Radix focuses a tab from script on mouse down, and the browser reports that focus as visible once any key has been pressed, so the Fluid ring stayed on a clicked tab. `lib/focus-source.ts` marks how focus arrived and the stylesheet keeps the ring for the keyboard. Rejected: editing the installed tabs.
- **Key hints.** Hidden on touch-first devices.
- **Test harness.** `scripts/lib/synthetic-app.mjs` boots the built server against synthetic data in a temporary folder with stand-ins for the T3 commands, and drives headless Chrome with focus emulation so menus stay open. `scripts/e2e-smoke.mjs` and `scripts/capture-screens.mjs` both run on it. The smoke test resolves card ids from fixture fingerprints through `/api/snapshot`, and the fixtures hold only synthetic names.

## Risks / Trade-offs
- A person writing from an automated-looking mailbox, such as `billing@client.example`, would be classified as automated. Mitigation: the reason is stored and shown as a chip in the `All` tab, and the rule list is conservative for subjects and bodies.
- Conversation keys change row ids for WhatsApp, Missive, and Email. Mitigation: archived and approved states are inherited by conversation key, and the prune step removes the old rows in the same sync.
- Light becomes the default for every operator on the first load after this change, because the saved choice moves to a new key (Decision 1). A choice made from then on is kept.
- The decision list takes the digit keys on multi-decision cards. Mitigation: the shortcuts guide states the rule, and the rail and the palette still switch views.

## Migration Plan
1. Additive SQLite migrations for `conversation_key` and `wait_reason` run at startup.
2. The first sync after deploy rewrites vault rows under conversation ids and prunes superseded rows. No manual step.
3. Rollback is a redeploy of the previous build. The extra columns are ignored by older code, and the next sync recreates file-keyed rows.

## Open Questions
- None blocking. Whether `--ink-muted` should be darkened globally for small text is handled by the separate text token in this change and can be revisited with the operator.
