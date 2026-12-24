## Why

Comms leaves the numbers out when it compares two names. So the chats of "Building Site 12" and "Building Site 14" are one person there. What Dusk knows of the two stands side by side, and a draft for one shows under the name of the other.

## What Changes

- A number in a name counts. "Building Site 12" and "Building Site 14" are two people in Comms, also when the number stands in front, or alone in brackets or behind a dash.
- Threads, issues and cards that name "Building Site 14" no longer show in the panel about "Building Site 12". A thread that is named exactly like a chat is with it, also when a label stands between the name and the number.
- A number is no name by itself. "Dana 2" still ties nobody together, just as "Dana" does not.
- "Dana Reyes 2" is no longer taken for "Dana Reyes" by the name alone. The same address or phone number still makes them one person.
- The same rule says whose a message is. When the person is called "Building Site 12", the messages of "Building Site 14" are somebody else's, also those that are stored already.
- A phone number, a day and a time in a name say nothing. So "Dana Reyes +49 170 0000001" and "Dana Reyes 14:30" are Dana Reyes.
- Seven digits or more that stand together can be a phone number, so they say nothing either, as before. Only those that begin with a year count, as in "Project North 2024-0012".

What stays:

- One address is one person, whatever number stands in the name. A help desk that writes as "Ticket 1042" and "Ticket 1043" stays one row, and so do two building sites with one address.
- The number in the title of a call can be the meeting's own. "Sprint 12 Review" and "Sprint 13 Review" are one row, and "Dana Reyes #3" is with Dana Reyes. Only once a chat or a draft has the name "Building Site 12", the calls "Building Site 12", "Building Site 12 #3" and "3 - Building Site 12" go there alone.
- A label with words says nothing, also when it holds a number. "Dana Reyes (Unit 12)" by WhatsApp and "Dana Reyes" by email are one person. So "Building Site (Unit 12)" and "Building Site (Unit 14)" are one too, as "Building Site (North)" and "Building Site (South)" are.

## Capabilities

### New Capabilities

### Modified Capabilities
- `comms-about-person`: which names are the same.
- `own-messages`: which names are the person's own.

## Impact

- `packages/shared/src/comms-people.ts`, the one rule for the server and the page.
- `server/src/comms/own-messages.ts` and `me.ts`: whose a message is. What is stored is marked again once.
- `server/src/comms/linked-work.ts` and `people.ts`: the work of somebody who is known only from a call such as "Dana Reyes #3", or only from a draft.
- `server/src/collectors/comms.ts`: the number in a name of the person speaks to nobody by itself, so "send 120 of them" is not for "Building Site 120". And "Robin Hale (2)" in a log is not Robin Hale.
