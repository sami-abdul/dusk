## 1. Specification

- [x] 1.1 Write the proposal, design, spec and tasks, and check that `openspec validate whatsapp-on-mac --strict` passes

## 2. Reader and intake

- [x] 2.1 Add the API types and `whatsappReplyTarget` to `packages/shared/src/whatsapp.ts`, with tests
- [x] 2.2 Add the read-only reader with the schema check, Full Disk Access detection and change detection in `server/src/adapters/whatsapp-mac.ts`, with tests on synthetic fixture databases
- [x] 2.3 Add the settings and intake in `server/src/whatsapp/`, feed chosen chats into Comms from `server/src/sync.ts`, and remove deselected chats' rows through `server/src/db.ts`, with tests
- [x] 2.4 Add the `/api/whatsapp` routes and wire them in `server/src/index.ts`, with route tests on Linux and on a simulated Mac
- [x] 2.5 Give the first read and the scheduled tidy-up one rule for media labels, so a WhatsApp photo or voice note from the Mac app keeps waiting on a reply while a vault log's bridge stub is still cleared, with a test through the tidy-up and a second read

## 3. Catalog

- [x] 3.1 Remove the placeholder WhatsApp Bridge entry from `server/src/connectors/catalog.ts` and the nudge rule, and update the tests that named it

## 4. Web

- [x] 4.1 Add `web/src/components/whatsapp/WhatsAppConnectPanel.tsx` with the status, the Full Disk Access steps and the chat picker, and show it in Settings, Connectors, with render tests
- [x] 4.2 Offer Open in WhatsApp for WhatsApp desktop conversations in `web/src/components/CommsView.tsx`, with tests
- [x] 4.3 Wire the panel into setup's step 4 once its per-integration Connect action has merged
