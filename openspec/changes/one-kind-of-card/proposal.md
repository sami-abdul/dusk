## Why

A card that comes over a paired link has only a text box. It shows the agent's raw text, and it has no choices, default, deadline, conversation, Done, Snooze, Hide, Priority, Undo or place in Closed. A question or an approval from T3 does not say what is asked. A person without the local history reader gets only such cards, for their own computer too, so they get a much poorer inbox than a person who has the reader.

## What Changes

- Every ask becomes a card in the one card store, whichever machine it came from and whichever way Dusk read it. One builder words every card: title, choices, default, deadline, kind, priority and the lines of a draft.
- The same buttons and the same routes serve every card: Done, Snooze, Later, Hide, Priority, Undo, Select, Closed, search and alerts.
- The same reply path serves every card. The thread's machine decides whether the answer leaves through the paired link or through the local `t3` command.
- Questions and approvals from T3 say what is asked and are answered in Dusk, on this computer too when it is paired.
- A failed run makes a card that says that it failed and why.
- When a machine is asleep, its T3 is too old, or its link may only read, the card says so, says what to do, and keeps typed text.
- Cards that exist when a person updates stay: none doubled, none lost, none alerted or sent twice.

## Capabilities

### New Capabilities
- `one-kind-of-card`: one card, one store and one way to act for the asks of every machine.

### Modified Capabilities

## Impact

- Server: a new builder in `server/src/collectors/`, a new keeper of machine cards and a thread access layer in `server/src/t3-host/`, small hooks in `aggregator.ts`, `routes.ts`, `adapter.ts`, `rpc-client.ts`, `db.ts`, `sync.ts` and `index.ts`.
- Web: `InboxView.tsx`, `CardDetail.tsx`, `SecretRequestBanner.tsx`, the reply hooks. `EnvironmentCard.tsx` stays only for "pair this machine again".
- `CLAUDE.md` rule 4 names the T3 commands Dusk may send, and gets the one that answers a question or an approval.
