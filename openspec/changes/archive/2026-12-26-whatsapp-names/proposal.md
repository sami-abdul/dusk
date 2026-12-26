## Why

In a WhatsApp group on the Mac, some people are called `+GIDDu8IGIAE=`. That is a note WhatsApp keeps for itself in the place of a name. Dusk takes it for a saved name, and leaves out the name the person gave themself. People who are mentioned show as `@` and 15 digits, WhatsApp's own number for them. So the card, the search, the alert and the summary name nobody a person knows. A message to somebody else also counts as the person's turn, because Dusk cannot tell whom it speaks to.

## What Changes

- A note or a number of WhatsApp's own is never shown as a name, wherever it came from.
- The name of somebody in a group is the first real one of these: the name you saved, the name of your chat with them, the name they gave themself as `~Name`, their phone number, and "Group member 1234" with the end of WhatsApp's number for them. Dusk looks for each by both numbers that WhatsApp has for a person.
- A mention shows the name by the same rule, and `@You` when it is you. One of somebody Dusk cannot find stays as it is written.
- In a group, a message that speaks to somebody else by a mention is not your turn. A question that was put to you by a mention before it still is.
- Conversations that are stored already get the right names at the next read. One that was archived or answered stays so.
- For the names Dusk also reads two more files in WhatsApp's folder, the contacts and the list of numbers, and there only the people in the chats you chose. The page says so. When one of these files is missing, the rest works as before.

## Capabilities

### New Capabilities

### Modified Capabilities
- `whatsapp-mac`: the names of people in groups, mentions, and whose turn it is after one.
- `command-inbox`: a message to somebody else leaves nothing to answer, also in the logs of the WhatsApp bridge.

## Impact

- `server/src/adapters/whatsapp-mac.ts`, `server/src/adapters/whatsapp-mac-names.ts`, `server/src/whatsapp/`, `server/src/collectors/comms.ts`, `server/src/db.ts`.
- `packages/shared`: two optional fields of a message and one more reason why nobody waits.
- The words of the WhatsApp panel, Comms and About.
