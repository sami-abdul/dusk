## Why

In WhatsApp conversations, reacting to somebody else's message with an emoji (for example a fire or thumbs-up emoji) often means "I saw this and handled it", yet Dusk currently reads no reactions from WhatsApp's desktop database. As a result, chats the operator already acknowledged with a reaction stay under "Waiting on you" until they write a text message or dismiss them by hand.

## What Changes

- Add an optional `reactions` array (`{ emoji, by: 'you' | 'other', name?, at }[]`, oldest first, active reactions only) to `CommsMessage` and `'operator_reacted'` to `CommsWaitReason` in `@dusk/shared`.
- Read WhatsApp desktop reactions defensively from `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf blobs (container field 7: sub-field 7.1 for others with an `idOf`-readable JID, sub-field 7.2 for the owner with only optional non-JID key id, emoji, and timestamp) in `server/src/adapters/whatsapp-mac.ts`, taking the newest 40 messages before joining, capping blobs at 256 KB and 200 reactions per message, falling back cleanly if the info table errors, isolating odd rows, and showing one plain note on Health, which counts as no problem, only when the table is missing/unreadable or zero reaction rows could be read.
- Add `answeredByOwnReaction` in `server/src/comms/first-look.ts`. The rules for words judge the whole conversation first. Of what they call open, an own emoji answers its own message and earlier messages without a question mark. Earlier open messages with a question mark, also those before the operator's last reply, and messages after the reaction stay open. A conversation that is closed without the emoji stays closed. Retracting a reaction restores "Waiting on you".
- Ensure a reaction-only change re-judges and writes the conversation row even though `commsEventKey` and the chat date do not change, so Comms updates immediately.
- Render standing reactions as WhatsApp-style emoji pills under chat bubbles (own and others') and show `"You reacted with …"` (with the time when present) on the conversation status line and About panel.
- Add a read-only diagnostic script `scripts/mac-check/whatsapp-reactions-shape.mjs` that prints only table/column presence, protobuf shapes, and counts (no message text, names, numbers, or JIDs).
- Document what is missing in Dusk's Slack reader (`server/src/linked-accounts/messages.ts`) for Slack reactions.

## Capabilities

### New Capabilities

- `whatsapp-reaction-answer`: Reading WhatsApp desktop reactions safely, settling waiting conversations up to the operator's latest reaction, and displaying reactions in Comms.

### Modified Capabilities

- `command-inbox`: Extend `CommsMessage` with active reactions and `CommsWaitReason` with `'operator_reacted'`, and display reactions on bubbles and resting status lines.

## Impact

- Shared: `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`
- Server: `server/src/adapters/whatsapp-mac-reactions.ts`, `server/src/adapters/whatsapp-mac.ts`, `server/src/db.ts`, `server/src/whatsapp/intake.ts`, `server/src/comms/first-look.ts`, `server/src/collectors/comms.ts`, `server/src/comms/about.ts`
- Web: `web/src/components/chat/grouping.ts`, `web/src/components/chat/ChatBubble.tsx`, `web/src/lib/comms-people.ts`, `web/src/lib/comms-about.ts`, `web/src/lib/comms-words.ts`
- Scripts: `scripts/mac-check/whatsapp-reactions-shape.mjs`
