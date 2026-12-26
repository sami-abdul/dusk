## Why

In Comms the person's own messages belong on the right. Dusk knew them only by the exact names in its settings. Somebody whose settings say "Robin Hale" and whom a tool calls "Robin Hale Moreno" was somebody else, so their messages stood on the left. The rules for whose turn it is read them as somebody else's words too, and conversations waited for an answer to the person's own question. On a new computer the settings hold no name at all.

## What Changes

- Dusk learns the person's name and address from the accounts they are signed in with, in the checks it makes of these accounts anyway.
- A full name that Dusk knows also counts when a tool adds further names after it, unless two people in that conversation could be the person. One word alone never does, and on a single mail a longer name says nothing, because that has an address.
- A press on a name in Comms offers "This is me". It counts in every conversation, and the message that confirms it has Undo.
- A message that Dusk took for the person's own because of its name shows that name, and a press on it offers "This is not me".
- What is stored is marked again when one of these changes: the messages change sides, the list says "You:", and nothing waits because of the person's own words. What was put away stays away.
- An address in the settings still decides whose mail it is. The address of a connected account only adds to it.

## Capabilities

### New Capabilities
- `own-messages`: how Dusk knows which messages in Comms are the person's own, and how they say it themselves.

### Modified Capabilities

## Impact

- `server/src/comms/own-messages.ts` and `me.ts` (new): the rule, and what is known about the person
- `server/src/collectors/comms.ts`, `sync.ts`, `linked-accounts/feed.ts` and `db.ts`: where conversations come in, and the repair of the stored ones
- `server/src/connectors/`: the name and the address in the answer to a check are kept with the account
- `PUT /api/comms/my-names`
- `web/src/components/comms/SenderName.tsx` (new), the chat bubble and the panel about a person
- `docs/features.md` and `docs/settings.md`
