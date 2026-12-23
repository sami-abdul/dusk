## Why

Three things on the screens outside the Inbox lose work or say something untrue.

- The text typed in the new thread window is deleted for good by Escape, by Cancel, or by one press beside the window.
- A rule can never be deleted. The app sends the request with a JSON content type and no body, and the server refuses it. Undo after "Remember and hide" fails the same way and leaves the rule behind.
- "Due today" and "overdue" follow the day in Pakistan for everybody. In Berlin an item due today turns overdue at 20:00, and in New York its card says overdue from 14:00.

## What Changes

- Closing the new thread window keeps its text, with the project, plan and branch chosen for it. The next opening shows them again. While there is text, a Clear text button empties the title and the brief, and its notice offers Undo. The button that closes the window is called Close. A thread that starts still clears the text.
- A request without a body no longer says it carries JSON, so rules can be deleted and the undo of a hide removes its rule.
- A due date is a day where the person lives: the zone saved with their quiet hours, else the server's own zone. A due date ends at the end of that day. This covers Linear, Plane and Jira items, and the card that lists due items. A new zone counts from the next read, without a restart.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: unsent text of the new thread window is kept, a rule can be deleted, and due days are the person's own.

## Impact

- `web/src/components/NewWorkstreamModal.tsx`, `web/src/lib/api.ts`.
- `server/src/person-time.ts` (new), `server/src/collectors/trackers.ts`, `server/src/collectors/tracker-triage.ts`, `server/src/linked-accounts/readers.ts`, `server/src/onboarding/apply.ts`.
