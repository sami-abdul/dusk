# Dusk: Design System

## Mode and visual world

- **What comes first:** Scanning speed, a clear urgency order and fast task flow outrank decoration.
- **Soft Light (`:root`, the default):** warm paper canvas `#F7F5F0`, fog rail `#F6F5F2`, surfaces `#FEFEFE` / `#FFFFFF` / `#F4F4F7`, selection `#EAEEF7`, hairlines `rgba(17,25,48,0.075)` and `rgba(17,25,48,0.13)`, ink `#12182A` / `#4A5266` / `#767E94`, slate-indigo brand `#3F5F9A`.
- **Soft Velvet Charcoal (`.dark`, by toggle):** canvas `#1A1C1F`, rail `#202226`, surfaces `#24262A` / `#2C2F34` / `#1F2125`, selection `#30333A`, hairlines `rgba(255,255,255,0.09)` and `rgba(255,255,255,0.16)`, ink `#EDEEF0` / `#B4B8C0` / `#848993`, brand `#8FB2EA`.
- The choice is stored under `command-inbox-theme-v2`. A script in `web/index.html` applies it and sets `theme-color` (`#F7F5F0` light, `#1A1C1F` dark) before the first paint. There is no ambient aura and no third theme.
- **Shell:** a fog sidebar holds Search (`⌘K`) at the top, 30px navigation rows with rolling counters at the right edge, the filter by group and a utility footer. The work area is one inset rounded card (`rounded-2xl`, 1px hairline, `--surface`). Phones get a top bar and a bottom tab bar.
- **In T3's window:** T3's desktop app has a side bar and light and dark of its own, so Dusk has neither there. One row of 40px over the page holds the pages as tabs, unless T3 draws them, then the groups as a menu, Search, Tidy now, the maintenance agent and the small buttons. The page fills the frame, without the inset card. List and card stand side by side from 760px of the frame on, three parts from 1044px. `web/src/index.css` moves `md`, `lg` and `xl` for it, only under `[data-in-t3]`. A narrower frame is no phone: it keeps the sizes for a mouse. All notices stand at the top right, under the row and the head of the page.

## Brand

- The name, tagline, colours and logo come from `packages/shared/src/brand.ts`. Never write the product name into a component: read `BRAND.name`. A test finds names written by hand.
- **Logo:** the sunset crescent, a ring with an orange, amber, violet and slate-blue sweep and an off-centre opening. Use `DuskLogo` from `web/src/components/DuskLogo.tsx`: 18px beside the name in the sidebar, 28px on the unlock screen. The opening is a real hole, so it works on any surface. Give it a `label` only where the name is not next to it.
- `BRAND.theme` repeats six tokens for code that cannot read CSS, such as the manifest. A test keeps them equal to `web/src/index.css`.
- `scenicGradient('light' | 'dark')` is the dusk sky for full-page moments such as onboarding. Keep it out of the working views.
- The PNG install icons are drawn from the same logo by `pnpm icons`.

## Urgency

Priority reads from a four-bar signal meter together with colour, never from colour alone.

| Level | Bars | Light | Dark |
|---|---|---|---|
| Urgent | 4 | `#EE6018`, strong `#D93848` | `#FF6B4A`, strong `#FF6E7F` |
| High, due soon | 3 | `#D97706` | `#F0A84B` |
| Normal | 2 | `#4E6FA8` | `#7FA6E0` |
| Low | 1 | `#8A91A3` | `#7B8190` |
| Done, healthy | none | `#2E8540` | `#6DCB84` |

- An urgent row also carries a faint tint wash (`--u-urgent-wash`) and an `Urgent` badge.
- Each level has a fill (`--u-*`), a text colour that passes on its own soft fill (`--u-*-ink`), a soft fill (`--u-*-soft`) and an edge (`--u-*-edge`).
- `web/src/lib/__tests__/contrast.test.ts` holds every text and pill pair to WCAG AA, 4.5:1, in both themes. Add the pair there when adding a colour.

## Typography

- Self-hosted variable fonts, with no request to a font CDN: `Geist Variable` for interface and reading text, `Geist Mono Variable` for counters, timestamps, keys, ids and code.
- The root font size stays at the browser's 16px, so every `rem` in the Fluid and Liquid Glass components and in the spacing scale keeps its designed size. The 13px reading size (`--fs-body`, 20px line) sits on `body`. Never put a font size on `html`: it shrinks every component at once.
- Type scale tokens, size over line height: display 28/34, title 16/22, subtitle 14/20, body 13/20, caption 12/16, micro 11/14.
- Message text uses the Fluid `.typeset` rules through `.ci-prose`. Both live in the `prose` cascade layer (`theme, base, components, prose, utilities`), so a utility class still wins over a prose style.

## Components

Use an installed component before writing a control by hand.

- **Fluid Functionalism (`web/src/components/ui/`, installed from the `@fluid` registry with the shadcn CLI and kept stock):** `button`, `badge`, `tabs`, `tooltip`, `dropdown`, `table`, `code-block`, `banner`, `confirmation`, `scroll-area`, `message-scroller`, `chat-message`, `input-message` and `file-thumbnail`, with `FluidProvider` at the root. Project behaviour goes in wrappers such as `ToneBadge`, `JumpToLatest` and `PromptComposer`, never in these files, so an update is a rerun of the CLI.
- **Liquid Glass (`web/src/components/liquid-glass/`, verbatim, never hand-edited):** `GlassCounter` on navigation badges, `GlassTabs` for the filter by group on phones, `GlassButtonGroup` for a card's `Done`, `Snooze`, `Priority` and `Hide`, `GlassActionButton` for a send that waits on a promise, `GlassSlideToConfirm` for confirming a draft was sent by hand, and `GlassToaster` for confirmations with Undo. Change them through props, `className` and `--glass-tint` only.
- `pdfjs-dist` is aliased to `web/src/lib/pdfjs-stub.ts`. The file thumbnail imports it, the app never renders a PDF, and the stub keeps the library out of the bundle.
- No chunk may pass 500 kB. `web/vite.config.ts` splits the vendors, and the image viewer, CSV table and HTML preview load on demand.

## The card list

- Open cards stand under day headings on the person's own clock (`packages/shared/src/when-needed.ts`): `Overdue`, `Today`, `Tomorrow`, each later day in the first two weeks (`Tue 29 Dec`), each month from the third week on (`January`), and `No date` last for offers and for reviews that no agent waits for. Today also holds what waits right now without a date. The Needs you counter counts Overdue and Today only. When nothing is left for today, one calm line above the first heading says when the next ask comes. A card has one row for each heading that its open questions stand under, made by `rowsOfCard`: a question under its own day, one without a day under Today while the agent waits for it and under No date when nobody does. Such a row looks like a card of its own. Its title is its question, or the card's title when it has several. Opened, it shows its own questions, and one quiet line leads to the rest (`OtherRows`). What is typed, pressed and closed there is for that row. Snooze, Hide, priority, the group and a tick are for the whole card. Midnight advances the list on its own (`useDayClock`). No row moves under a hand: the list keeps its order while a pointer, a finger or the keyboard is at work in it, and goes on once that left or did not move for two minutes (`useSteadyPlaces`).
- Headings and rows are one list. Whatever leaves fades at once and gives up its place, and all that stood below moves up together. Another tab, group or filter shows its list without motion.
- The plate alone marks the open row, and it glides from row to row. Every headline has the same weight, so opening a card never changes the height of its row.
- The list keeps its place. When the open card leaves, the next one below opens. The list scrolls only when the open row is out of sight.
- A row says what sets its card apart, and nothing that would stand on every row: another machine than the computer the app runs on, a deadline when there is one, in Later when the card is back, in Closed how it was closed when that was not a plain Done. The time at the right is how long ago the question was asked, and in Closed how long ago the card was closed.

## Card canvas

- A card is three stacked rows that never overlap: a 48px header with the action group, the conversation, and the questions docked above the reply field.
- The ask is always open, at full column width, with a soft urgency border. A card opens scrolled to its ask, with the message before it in view.
- The reply field never takes focus by itself, and is always on screen where an agent reads what is typed, or where one starts with it. A card without an agent has no questions, and a button to the place it came from. Somebody's message, an alert and a sign-in without an agent have no reply field.
- What a card is called and what it offers comes from `cardFace` in `web/src/lib/card-kinds.ts`, never from a condition in one part of the page.
- Each question is a box that needs no other text: what is asked, what it is about, until when, what happens without an answer, what it points at word for word, and its own answers. One question on a phone or in a narrow column stands right under the message and has no head.
- With one question in view a press on an answer sends it. With several a press chooses, and one Send takes them all along. What goes out stands on the card before it does, and nothing goes at one press while the reply box holds something. "Approve all defaults" is the only glass button here, and stands as glass only where it sends. The row then says "On its way" until T3 has the answer, and a button whose message stopped says so.
- A default that several questions share, letter by letter, stands once in a quiet box above the first of them (`DefaultLine.tsx`): which questions it is for, its words and one "Approve default", which presses it for each. Where anything differs, each question keeps its own. A default that only waits has its words, "Until you answer:", and no button.
- What the agent recommends is the first button and says "Recommended" behind its name. It is filled where one press sends, and tinted where several answers are chosen first, because filled means chosen there. A long name goes on in a second line, so that the button stays inside its box on a phone.
- An answer that reaches somebody or cannot be taken back opens a strip under its question (`OnceMore.tsx`), with the agent's own words, the answer and the second press. No dialog.
- "Not now" opens a menu that asks until when, so nothing on the card moves. The day stands on the question with Undo.
- While a plan reads the message, one quiet line as high as the buttons holds their place (`useSteadyAsk.ts`). What the page learns later waits until the pointer, the focus and an open menu have left the questions.
- The questions take up to two thirds of the window above the reply field, and scroll inside that.
- What T3 itself waits on is answered inside its ask: the form of a question, a sign-in or an approval. The card has no reply field then.
- What an agent asks leave for stands in frames that nothing else on a card has (`AgentWords.tsx`). It is text alone, letter by letter to its end, with numbered lines in code and a mark for a letter that does not show. Nothing in a frame can be pressed. The buttons below are no glass, and take a press once a person can have read that far (`useReadThrough.ts`).
- When the thread asks something newer while its older card is open, a strip under the header says what, and leads there. The words a person reads stay where they are on the screen.
- Nothing folds or leaves below a hand. An item that the person's own words settled shows its tick and keeps its height while a finger, the pointer or the keyboard's focus is at the decisions, and folds after that. A card that words closed stays while something typed or chosen in it is not sent. `web/src/lib/hand.ts` and `web/src/lib/still-open.ts` know both.
- Day pills ride the top of the conversation while the reader scrolls and fade once the view rests. A scroll the app makes, as when a card opens, does not raise them.
- The jump-to-latest button sits in the right corner of the conversation, clear of the text.
- Notices leave the work in view. On a computer they stand in the sidebar, right above its foot and as wide as its rows, so no row of the list, action of the card or reply field is covered. On a phone they stand top-centre, and under the head of an open card. The page stays still as one arrives: `gather` is off.
- A card that newly needs the person has a notice of its own on a computer, at the top right, under the buttons in the head of the page (`NewCardNotices.tsx`). It names the card and its source, and `Open` leads there. Several are one notice with their number. It goes after 8 seconds, or once its cards are dealt with on any device. Nothing of the page shines through it. On a phone it stands with the other notices.
- A notice says what happened and to which card. The card's name stands in quotes, by its headline, or by its thread where the headline is a state such as "The run stopped", so it never reads as the result. It opens the card. Done, Snooze, Hide and Reopen go through `lib/card-moves.ts`, for one card or many: each has Undo in its notice, and `Z` takes them back one after the other, also once the notice is gone. The notice that `Z` takes back shows the key.
- Hide asks nothing first. The card goes at once, and the notice offers the next step, `Always hide this thread`, as a second button below the words and `Undo`, as wide as the notice. One `Undo` then takes back the card and the rule. An offer names what it will do and stands only where a person may want it next.
- A rule reads as a sentence with the name of its thread, such as “Cards from the thread “Nightly digest” are hidden.”, never as fields and IDs. `lib/rules.ts` writes it.
- A failed action says what did not happen, why in plain words, and offers `Try again` where that can help. A card that somebody else changed first is no error: the notice says so, and the page shows it as it is now.
- A draft for a person is copied and sent by the operator, then confirmed with the slider. The app never sends it.

### A card on a phone

A phone is a screen under 768px of width, or a touch screen under 1024px of width and 500px of height, which is a phone on its side. `usePhoneLayout` is the one place that says so.

- An open card lies over the whole app, bars included, and the list stays where it was under it. The layer is as tall as the visible part of the page (`useVisualViewport`), so a keyboard never covers the reply field, and the line above the field stays in view.
- The head is one row: back, the title on up to two lines, Done in words, and More. More opens a sheet from below (`PhoneSheet`) with every other action.
- The questions, the bar of a draft and a tool suggestion stand in the conversation, after the question. The dock holds the reply field, and above it the row that sends once an answer is chosen.
- While an answer is still needed below the visible part, a label names it, such as "4 questions", and leads there.
- Every target in the head, the sheets and the questions is at least 44px high.

## When Dusk does not answer

- One line on top of the page says why, and what to do (`AwayStrip`, with the words in `web/src/lib/away-words.ts`). Nothing else on a page reports a lost connection, and a gap of a few seconds, such as a restart, passes without a word.
- The line covers nothing. `web/src/components/away/away.css` moves the page and every layer that fills the window down by its height. Give a new layer of that kind `fixed inset-0`, or a rule there.
- A request to the server goes through `apiFetch` or `reach`, so an answer that never came reads as a sentence.
- A part of the page that loads on its own goes through `lazyPart`, so it still opens after Dusk stopped. What it could not read, it reads again with `useAgainWhenBack`.
- After an update the page loads itself anew (`web/src/lib/newest-page.ts`), once that takes nothing from anybody. A view that holds something which would end with it says so with `onBusyChange` or `registerUnsentWorkGuard`. An open window or menu has the `role` of one, a text field that was written in is found by itself.

## Comms

- Three columns from 1280px: people (276 to 340px), the conversation, and the panel about the person (272 to 340px). From 1024px a button opens the panel over the page. Below that one column shows at a time. On a phone the conversation covers the app's bars, and the panel comes up from below.
- One row of 54px per person: initials with the channel at the foot, the name, whose turn it is, the time the list is sorted by, and the last line. "Your turn" is the only word in a row that takes the brand colour.
- One line above the messages says whose turn it is and why. The sentences of the list, that line and the panel come from `web/src/lib/comms-words.ts`, so they never disagree.
- The composer says in one line what will happen and as whom. The person's own words go with Enter or the button, and a notice offers Undo for five seconds. An agent's words end in the slider, and a WhatsApp reply in WhatsApp's own send button.
- Words in the composer that are taller than their room fade at the edge where they go on, and a line ends them there. The line somebody types in never fades.
- An open conversation is never swapped for another one. When it closes elsewhere, it stays in its last form and the next person is offered.
- Words that were typed and whose field closed stand above the composer until someone uses, copies or drops them.
- A draft that was copied or slid and closes meanwhile stays in the composer and asks whether it was sent. The newer draft opens after the answer, so it never counts as sent in its place. Until then the person's row says "Sent?" where it said "Draft", and the tab of its channel has a dot, as when somebody waits there.
- The logo of a tool (`web/src/components/logos`) stands only beside its name: in the channel tabs and in the channel filter. Avatars and messages carry the quiet icon of the channel's kind.
- Buttons are 28px high beside a mouse. Where a finger works the screen, on a phone and on a tablet, every target is at least 44px high. `web/src/components/comms/controls.tsx` holds both sizes. Where that makes the row short, the person's name comes before the smaller words beside it.
- On a phone the conversation is a container named `comms`, as high as the visible part of the page. `low:` (up to 460px) is a phone on its side: the channels stand beside the line about whose turn it is, and the last two rows of the composer are one. `flat:` (up to 260px) is the same phone with its keyboard up: the name and that line go, the field and the newest message stay. Both are defined in `web/src/index.css`.

## Alerts and sound

- `AlertChoices.tsx` is the one choice of alerts, in Settings and on the last screen of setup. Beside it one sentence says what this browser does not do, and nothing stands there where it does all of it.
- The app has one sound, for a card that newly needs the person: two soft tones, half a second long, loud enough beside music. `lib/alert-sound.ts` makes it. Nothing else rings, and nothing rings in the quiet hours.

## Workstreams

- One wide list, with the panel about one workstream beside it from 1280px. The panel takes 420 to 560px by the window, and its edge can be pulled from 380 to 720px. Below 1280px it opens over the page, and on a phone it is a page of its own.
- A row says five things: how it stands, where it stands with what comes next, when it needs the person next, who it waits on, and when it last moved. In a list under 600px of width the sentences stand under the name.
- When a row needs the person next stands at one place in every row, also when that is never ("Nothing for you"). Red is for overdue alone and the brand colour for today alone, both with the words that say so. A later day, a need without one and none are grey. What is overdue, for today or ready to be looked at has two lines for what it is about, so it can be read without opening the row, and a later day has one. The words of the days and their order come from `packages/shared/src/when-needed.ts`, and `web/src/lib/workstreams-need.ts` makes sentences of them. A press opens what they mean, and a press on the rest of the row opens the panel as ever.
- The line over the list answers two questions about everything that the page shows, and stands in every tab: how much is overdue, in red, and when the person is needed next from now on, where and for what. A long list of late work never hides what comes next. The two have a press each: the first goes to the tab "Needs you", which begins with Overdue, and the second opens what it names, in that tab when its row is not in the list. On a phone they stand one under the other. Until the first look after a start is through, the line and the rows say "still looking" and never that nothing needs the person.
- The tab "Needs you" has the headings of the list of Needs you, by day, and its number counts overdue and today. The other tabs keep the groups of the person. In a group the first to need them stands first: overdue, today, what is done, a later day, no date, and then the rest by how it stands. One that needs them on some day is not folded away with the quiet ones. What needs them in none of the workstreams of a group has a line in it, also when that is a single thread, and under a day that line stands among the rows by its time.
- A press on a row never moves the list. It shows in the panel what needs the person there. The button at the end of a row lists its pull requests in the panel, and only the arrow at its start unfolds something, its tasks, one row at a time. A row has neither where there is nothing to show.
- The panel has parts with a switch at its top. A part is in it only while something is in the part, and the panel opens on the first one: what needs the person, what an agent finished, the pull requests, or what the work is about. What needs them only on a later day stands after what is finished.
- What an agent finished stands above what it wrote, with the way to look at it. A long report shows as much as there is room for and a button for the rest. The two ways on, "Looks good" and "Say what to change", stay at the foot of the panel. The words of the person show there as well until T3 has them.
- A question is answered in the panel, and it is the card of Needs you itself: `CardDetail` with `side`. What that card learns is here too, so nothing of it is built a second time. Its head is one line with the name, Done and the rest behind "…". Several questions have a list of one line each above the open one, no higher than about a third of the panel. In a lower window it gives way down to three lines, so that the card keeps 500px. A phone on its side has room for the card alone.
- A question opens with what is asked and its buttons in sight, and as much of the message above them as there is room for (`whatIsAsked` in `web/src/components/inbox/place-keeper.ts`).
- Rows and groups keep their places while the panel is open, because an answer there is often the last thing that its work waited for (`web/src/components/workstreams/useSteadyOrder.ts`). How a row stands changes at once. One that was the last to be done keeps its place until the notice with Undo has gone, also with the panel closed.
- A bubble comes up over a text only while some of it is cut off (`web/src/lib/cut-text.ts`).
- `web/src/lib/workstreams-words.ts` holds the sentences of the list and the panel, and `web/src/lib/workstreams-list.ts` what is listed and in which order.
- Each standing has a mark, and a word where the row does not say it anyway. "Needs you" is the only one in the brand colour, and it means today or overdue.
- Bright green (`--done`) means finished work that nobody has looked at, and nothing else on this page. It has the mark, the word, the number in a tab and the button "Looks good". Their letters are dark (`--on-done`), because white is too weak on it. The ground of the row is pale (`--done-soft`), and small words on it take `--ink-secondary`. What a tool paints green, such as a state or a pull request that is ready, is grey here. Beside "Workstreams" in the sidebar a dot in the same green has a darker edge, so that it shows on a light ground.
- What would push the rest of the list away is one line: the quiet ones of a group, what belongs to none of its workstreams, the dismissed ones and the hidden groups. Hundreds of tasks open in the panel, 40 at a time and with a search.
- The list never jumps. A new answer or a change of the person is drawn through `commit` of the page, which keeps the line under the mouse where it is.
- Above the list stands only what somebody has to know to read it right, such as a machine that is missing. That the work is being sorted stands in the title bar, where it moves nothing.
- Each workstream, group, repository and project has one menu: behind its three dots, on a right-click, and on a long press. Another page takes the place of the first one, so nothing opens beside it. Whatever dragging does is in the menu too.
- A change shows at once and has Undo in its notice. A refused one goes back, and the notice says why in the words of the server. What somebody writes about their work saves when they leave the field, and the field says so.

## Motion

- Fluid springs (`spring.fast`, `spring.moderate`, `spring.slow` in `web/src/lib/springs.ts`) and the Fluid hover highlight that glides from row to row.
- `prefers-reduced-motion: reduce` stops the urgent ring, the breathing dots and the view reveal.

## With a finger

- `web/src/touch.css` holds these sizes for every page. Each button, menu row, option and field is at least 44px high, no text is under 12px, and the text of a field has 16px, so an iPhone does not zoom. A new component needs no word about it, and with a mouse nothing changes.
- A control that has to look smaller, such as a switch, reaches past its own edge with `after:absolute after:-inset-…`. The stylesheet leaves those alone.
- The glass controls are drawn at fixed sizes. Give them a larger `size` while `useFinger()` is true.
- A small drawing with letters in it sets `--least-text: 0px` for itself.
- A phone on its side is about 390px high. The variant `turned:` is for it: put what takes a line of its own beside something else there.
- The page reaches under the notch and the home bar. The shell and every layer that covers the page keep what can be read or pressed clear of them, with `env(safe-area-inset-…)`. At the top write `var(--edge-top,env(safe-area-inset-top))`: while Dusk is away, the line at the top keeps clear of the notch for them. A menu comes from `MenuContent` in `components/Menu.tsx`, which keeps it inside the free part of the screen.

## Going back

- Each open thing has one entry in the browser's history: a view other than the inbox, a card, a conversation, a workstream, a window, a menu, a picture. The back gesture closes the one on top, and leaves the app only from the inbox itself.
- `BACK` in `web/src/hooks/useBackLayer.ts` says what lies on what. A new layer calls `useBackLayer` with its level. One that cannot close yet, because it is saving, answers `false` and stays.
- Setup has one entry for each screen. Menus have one only with a finger.

## Focus and keys

- Focus rings follow `:focus-visible`. The Fluid tabs draw their ring from script, and Radix focuses a tab from script on mouse down, which the browser reports as visible once any key has been pressed. `web/src/lib/focus-source.ts` marks `<html data-focus-from>` and the stylesheet keeps that ring for focus that arrived by keyboard.
- Key hints are hidden on touch-first devices.
- The shortcut guide (`?`) renders `SHORTCUT_GROUPS` from `web/src/components/ShortcutsModal.tsx`, without the keys that do nothing on the open card (`shortcutsFor`). `docs/shortcuts.md` lists all of them, and a test compares the two. Single keys that act on the open card go through `web/src/hooks/useCardKeys.ts`.

## Craft floor rules

- No eyebrow kickers above headings.
- No nested cards or stat-card walls standing in for real content.
- No full-height one-sided border stripes on rounded boxes.
- No emoji or raw Unicode glyphs standing in for icons. Use Lucide icons at one stroke weight.
- Theme the browser defaults: `::selection`, `caret-color`, `:focus-visible`, scrollbars, `tabular-nums` on numbers.
- A text field that grows with its text uses `useAutoHeight`, which fits again when the width changes. A field measured while its panel is hidden reads as empty.
