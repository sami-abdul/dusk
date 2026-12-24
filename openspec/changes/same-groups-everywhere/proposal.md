## Why

The Workstreams page sorts a person's work into groups. The menu on the left still says "Workspace" and lists other names, Settings hides by those names, and a card is filed by the words of its thread's title. A person who looks at a group on the page and then at the Inbox sees two orders for the same work, and hiding a group on the page leaves its cards in the Inbox.

This change takes over section 5 of `find-workstreams`: cards and conversations stand in the group of their thread's workstream, and what the settings file names itself wins.

## What Changes

- Every card, draft, thread, task and T3 project stands in the group that the stored list of workstreams gives it. What the list does not know is filed by the settings file as before.
- When the list changes, all of them follow at once, without a restart. Nothing is opened, closed, moved to the top or alerted by it.
- The menu, the phone, Settings, Command-K, Comms, the connectors and the form for a new thread say "Group" and show the names and the order of the Workstreams page. "Workspace" and "context" leave the screen.
- The switch in Settings hides by these groups: lists, counts, activity and alerts. What is hidden today stays hidden.
- A chosen filter whose group was merged into another one follows it. When its group is gone or hidden, the filter goes back to "All". With fewer than two groups there is no filter.
- Work and Personal of a new install leave once groups were found. What stood there and has no group stays under "All".

## Where the group is kept

A card stores its group, in a column of its own beside the workspace. It is not worked out at each read, for three reasons:

- The lists of closed cards and of activity are cut to a length in SQL, and hidden groups have to be out before that.
- A machine that has sent nothing since the start leaves its cards where they stood, instead of having them jump at every restart.
- The whole store is filed again once for each version of the list, not once for each card and read.

The workspace stays what it was: how the settings file files something. Typed text, sent history, taught rules, conversations that were closed and people in Comms hang on it, so a change of groups loses none of them. No screen names it any more.

## Capabilities

### New Capabilities
- `same-groups`: which group a card, a conversation, a thread and a task stand in, how they follow a change, and how the groups are named, chosen and hidden on every screen.

### Modified Capabilities
- `command-inbox`: the counters in the menu and the filter go by group.

## Impact

- `server/src/contexts/`: asks the list, files the stored rows, and says which groups there are and which are hidden
- `server/src/db.ts`: a column `group_id` on cards, conversations, threads, projects, tracker items and rules, and on a card of due tasks the group of each task
- `server/src/sync.ts`, `t3-host/aggregator.ts`, `comms/`, `services/automation.ts`: hidden goes by group
- `server/src/workstreams/found/filing.ts`: the question that is asked of the list. The list itself is `find-workstreams`
- `packages/shared`: `groupId` on the rows, and the groups in page order
- `web/`: the filter and the words
