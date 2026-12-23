## Why

Comms lists conversations. A person who writes by WhatsApp and by email is two rows, a person with a draft waiting is a third, and nothing says where things stand with them: who has the next move and since when, what each side still waits for, when the last call was, and which work belongs to them. The new Comms screen shows one row per person and a panel about them, and needs this from Dusk's own database.

## What Changes

- One shared function groups conversations into people. Within one workspace the same email address, the same phone number, or the same full name of two words or more is one person. A first name alone never joins two rows, and a group chat or a channel is a row of its own.
- The snapshot carries `people`: everyone who waits or has a draft, and the newest others, each with their conversations, the last line, who has the next move and since when. A stored conversation the snapshot leaves out is one request away.
- `GET /api/comms/people/:id/about` answers with the status line, facts, open points on both sides with the message each came from, the draft, calls and linked work. It reads only Dusk's database, and it leaves out what Dusk does not know.
- When the person agreed to background tidying, it also writes a short summary per person: two sentences and up to three open points on each side. It sends only conversations with a waiting message, once per state of the conversation, with a cap per day.

## Capabilities

### New Capabilities
- `comms-about-person`: people in Comms, and what Dusk can say about each of them.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/comms.ts`, `packages/shared/src/comms-people.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`.
- `server/src/comms/`, `server/src/services/automation.ts`, `server/src/sync.ts`, `server/src/db.ts`, `server/src/index.ts`, `server/src/collectors/comms.ts`.
- `web/src/lib/comms.ts` and `web/src/lib/api.ts`, to read the new fields. The screen itself is the change `comms-three-pane`.
