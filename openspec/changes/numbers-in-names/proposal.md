## Why

Comms leaves the numbers out when it compares two names. So the chats of "Building Site 12" and "Building Site 14" are one person there. What Dusk knows of the two stands side by side, and a draft for one shows under the name of the other.

## What Changes

- A number in a name counts. "Building Site 12" and "Building Site 14" are two people in Comms, also when they write from one email address, and also when the number stands in brackets, behind a dash or in front.
- A number is no name by itself. "Dana 2" still ties nobody together, just as "Dana" does not.
- A phone number in a name still says nothing. "Dana Reyes 0170 1234567" is Dana Reyes.
- "Dana Reyes 2" is no longer taken for "Dana Reyes" by the name alone. The same address or phone number still makes them one person.
- Threads, issues and cards that name "Building Site 14" no longer show in the panel about "Building Site 12".

## Capabilities

### New Capabilities

### Modified Capabilities
- `comms-about-person`: which names are the same.

## Impact

- `packages/shared/src/comms-people.ts`, the one rule for the server and the page.
