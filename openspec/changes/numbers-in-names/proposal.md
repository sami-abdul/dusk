## Why

Comms leaves the numbers out when it compares two names. So the chats of "Building Site 12" and "Building Site 14" are one person there. What Dusk knows of the two stands side by side, and a draft for one shows under the name of the other.

## What Changes

- A number in a name counts. "Building Site 12" and "Building Site 14" are two people in Comms, also when they write from one email address, and also when the number stands in front, or alone in brackets or behind a dash.
- Threads, issues and cards that name "Building Site 14" no longer show in the panel about "Building Site 12".
- A number is no name by itself. "Dana 2" still ties nobody together, just as "Dana" does not.
- "Dana Reyes 2" is no longer taken for "Dana Reyes" by the name alone. The same address or phone number still makes them one person.
- A phone number in a name says nothing, so "Dana Reyes +49 170 0000001" is Dana Reyes.

What stays:

- The number in the title of a call can be the meeting's own. "Sprint 12 Review" and "Sprint 13 Review" are one row, and "Dana Reyes 1:1" is with Dana Reyes. Only the call "Building Site 12" goes to "Building Site 12" alone, once a chat or a draft has that name.
- A label with words says nothing, also when it holds a number. "Dana Reyes (Unit 12)" by WhatsApp and "Dana Reyes" by email are one person. So "Building Site (Unit 12)" and "Building Site (Unit 14)" are one too, as "Building Site (North)" and "Building Site (South)" are.

## Capabilities

### New Capabilities

### Modified Capabilities
- `comms-about-person`: which names are the same.

## Impact

- `packages/shared/src/comms-people.ts`, the one rule for the server and the page.
- `server/src/collectors/comms.ts`: the number in a name of the person speaks to nobody by itself, so "send 120 of them" is not for "Building Site 120".
