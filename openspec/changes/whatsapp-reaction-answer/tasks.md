## 1. Shared contract and first-look rule

- [x] 1.1 Add `CommsReaction`, `CommsMessage.reactions`, and `'operator_reacted'` wait reason to `packages/shared/src/types.ts` and `packages/shared/src/schemas.ts`.
- [x] 1.2 Create `server/src/comms/first-look.ts` with `answeredByOwnReaction(messages)` and wire it into `classifyCommsAttention` and `openMessages` in `server/src/collectors/comms.ts`.

## 2. WhatsApp desktop reaction reader and intake

- [x] 2.1 Implement strict protobuf wire parsing and Field 7 reaction extraction in `server/src/adapters/whatsapp-mac-reactions.ts`.
- [x] 2.2 Join `ZWAMESSAGEINFO.ZRECEIPTINFO` in `server/src/adapters/whatsapp-mac.ts`, resolve reactor identities (`you` vs `other` and display names) via `WhatsAppPeople`, fall back to zero reactions on missing/unexpected shapes, and include open waiting chats on re-reads.
- [x] 2.3 Preserve reactions in `server/src/whatsapp/intake.ts`, show the plain note on Health when reactions are unreadable, and ensure reaction-only updates re-judge and update stored rows.

## 3. UI and diagnostic script

- [x] 3.1 Pass reactions into `ChatMessage` and render WhatsApp-style emoji pills under `ChatBubble`.
- [x] 3.2 Add `"You reacted with …"` wording (with time when known) in `web/src/lib/comms-words.ts` and `server/src/comms/about.ts`.
- [x] 3.3 Add read-only diagnostic script `scripts/mac-check/whatsapp-reactions-shape.mjs` printing shapes and counts only (zero text, names, numbers, or JIDs).

## 4. Verification

- [x] 4.1 Add server, web, and script tests for protobuf parsing, own/other/retracted reactions, the note on Health for a bad shape, `answeredByOwnReaction`, reaction-only sync updates, and bubble/status rendering.
- [x] 4.2 Run `hq/types`, targeted tests, GitHub `dusk/tests`, and browser screenshots on GitHub across wide, medium, and phone sizes in light and dark mode.
