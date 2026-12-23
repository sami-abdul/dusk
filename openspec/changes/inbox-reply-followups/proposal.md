## Why

A reply typed in the Inbox lives in up to six places: the card's draft, a queue, a record of the last unconfirmed send, staged files, a draft's edits and the memory of the open pane. Each place has its own rule for when the text goes. So text is lost, shown twice or shown out of date when the ask moves, a card closes, the page reloads or a second window is open. A retry makes a new command in T3, so it can post twice, and Dusk tells its own messages in T3 by their words, so a message typed by hand can pass for one of ours.

## What Changes

One rule replaces those:

- **One place.** Typed text is in the card's reply box or in one message under the conversation. Send moves it into a message, Edit moves it back, Remove deletes it. Nothing else deletes it. It is kept in the browser, and every open window shows the same copy.
- **One ID.** A message gets its ID when the person presses Send, and keeps it in T3. T3 takes each ID once, so sending again never posts twice. A message leaves the browser when T3 has its ID. Dusk knows its own messages by ID, never by their words.
- **One ask.** A message belongs to the ask that was on the card when Send was pressed. The server refuses it for any other ask. It then stays under the conversation with the reason, Edit and Remove.

What follows from the rule:

- A slow or unreachable T3 needs no decision from the person. The message says so and is sent again with the same ID until T3 answers. **BREAKING** for the check-then-retry banner, which goes.
- When a card closes while text for it is unsent, the text moves to the thread's next ask, or stays in the Inbox under "Not sent" with Copy and Delete.
- Cards of linked machines, which are the only cards on a computer without T3's history reader, use the same box and the same messages.

Three faults outside the rule:

- "The agent has finished" shows only when a closing block says DONE, not when the word is only mentioned.
- A snoozed or hidden request card stays snoozed or hidden when T3 drops its request for a moment and lists it again.
- A card removed by an action does not come back before the next full sync.

## Capabilities

### New Capabilities
- `inbox-replies`: where typed text lives, when it counts as sent and which ask it belongs to.

### Modified Capabilities
- `command-inbox`: the composer, the decision draft and the queue follow `inbox-replies` in place of a check for the sent text, a verification banner and a paused queue.

## Impact

- `server/src/index.ts`, `server/src/db.ts`, `server/src/t3-host/`, `server/src/collectors/t3.ts`, `server/src/collectors/t3-runtime-requests.ts`.
- `web/src/components/composer/`, `web/src/components/inbox/`, `web/src/components/environments/EnvironmentCard.tsx`, `web/src/components/decision/`, `web/src/lib/draft-store.ts`.
- The rules of `keep-typed-text-on-newer-ask` stay, with two changes: files and lane stay with the text, and an unconfirmed reply is a message under the conversation, not text in the box.
- Nothing changes in T3. Drafts to other people still go out only after a person confirms.
