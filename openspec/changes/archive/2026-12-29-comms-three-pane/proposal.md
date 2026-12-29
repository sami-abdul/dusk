## Why

Comms lists conversations, not people. One person who writes on WhatsApp and by email is two rows, an agent's draft for them is a third, and nothing on the screen says in one place where things stand with them and what to do next. Two parts of the send flow also mislead. Copy puts a draft on the clipboard without asking whether something came after it. The note after a confirmation says "Sent message to X." and does not say which draft. A reply whose delivery is unknown can be sent a second time with two presses.

## What Changes

- Three columns under one title line: people, the open conversation, and "About" that person. The title line says when the data was last read, and says so when the page is offline.
- One row per person over all channels, with who has the next move and since when. "Waiting on you", "Drafts" and "All" carry counts of people, and the sidebar badge counts people by the same rule. Search, a filter menu for channel and workspace, and a sort menu for newest or longest wait.
- The conversation has buttons and keys for the next and previous person, channel tabs when there is more than one channel, one line that says how things stand, and it opens at the newest message. Older messages load while reading up. "New messages" appears when something arrives meanwhile.
- One composer for every case: an agent's draft, a reply in a linked account, WhatsApp on the Mac, and a conversation that can only be read. Each says in one line what will happen and as whom. After a confirmed send it can open the next person who waits.
- A draft sits in the composer under the conversation it answers, in place of a dashed bubble in an otherwise empty thread.
- Copy asks first when something came after the draft. The note after a confirmation names the draft. A reply whose delivery is unknown stays locked until the operator says whether it arrived.
- "About" shows the status, key facts, what waits on each side, the draft, calls and linked work. Below 1280 pixels it folds into a button. On a phone the screen shows one column at a time, the panel is a sheet from below, and the back gesture closes one layer at a time.
- `CommsView.tsx` is split into parts with one job each under `web/src/components/comms/`.

## Capabilities

### New Capabilities
- `comms-screen`: the people list, the conversation, the composer, the About panel, and how they fold.

### Modified Capabilities
- `command-inbox`: the Comms badge and the default tab count people, not conversations, and a pending draft is edited in the composer.

## Impact

- `web/src/components/CommsView.tsx`, new `web/src/components/comms/`, `web/src/lib/comms.ts`, the Comms part of the loading skeleton, the shortcut guide, and the smoke test and capture scripts.
- `packages/shared/src/badges.ts`, new: the badges of the menu, out of `sorting.ts`. The Comms badge counts people.
- `packages/shared/src/comms-people.ts`: a chat whose answer went out as a draft no longer waits.
- The panel reads `GET /api/comms/people/:id/about`. Copy reads `GET /api/comms/:id/later-activity`, which arrives with its own change. Until then Copy works as before.

## When this was filed away

Filed on 29 December. "Workspace-Scoped Left-Rail Counters" has the rule of `asks-by-day` that only what is overdue or for today counts, and the date pills of a conversation go by the viewer's own time zone, as the specs said by then.
