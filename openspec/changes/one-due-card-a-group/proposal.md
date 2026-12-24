## Why

A person chooses the group "Acme" and reads the card "27 tracker items due" from Plane. Two of the 27 are Acme's, and those are from Linear. The other 25 are Northwind's.

There is one card a day for each workspace of the settings file. Without such a file every tracker stands in the same workspace, so all due tasks land on one card. It is named after the tracker of its first task, and it shows whole under each group that one of its tasks belongs to. Done, Later, Hide and a priority on it reach the tasks of every client.

## What Changes

- The tasks that are due stand on one card for each tracker and each group. Tasks in no group get one card for each tracker, in no group.
- What the person does to one of these cards reaches only its own tasks. A remembered priority and "Always hide" keep to its tracker and its group, and go into no other group. Rules from before the update go on as they are.
- A task that was closed, hidden or put off today stays so. What comes up after that comes up without it. Until now, one new task brought back all that was closed.
- A task that is new in a project of a group is on the card there at once. Until now it stood in no group before the next look for groups, minutes later, which nobody saw as long as all shared one card.
- When a project goes to another group, its due tasks go to the card there at once. They keep what the person did to them, nothing alerts and nothing looks new.
- The first start after the update deals out the cards of before in the same way, closed ones and those that were put off too.
- The list of a group for each task on a card, and what was built around it, goes: a card stands in one group, or in none.

## How it is kept

A card of due tasks is found by its tracker, its group and the day it came, not by a key made from its workspace. So a group that goes into another one, a project that moves and a card from before the update need the same step and no other: each card is split by the tracker and the group of its tasks, and open cards of one day that then stand for the same are made one.

## Capabilities

### New Capabilities
- `due-tasks`: which card a due task stands on, what the person's Done, Later, Hide and priority reach, and how due tasks follow their group.

### Modified Capabilities

None that is in `openspec/specs/` yet. One scenario of `openspec/changes/same-groups-everywhere/specs/same-groups/spec.md` says it the new way.

## Impact

Which card a task stands on:

- `server/src/due-cards.ts`: new. Splits the cards by tracker and group, makes open ones of the same kind one, and writes those of today
- `server/src/collectors/tracker-triage.ts`: what a card of due tasks says
- `server/src/linked-accounts/account-reads.ts`: hands over what the trackers said, and no longer knows how the cards are kept
- `server/src/db.ts`: a copy of a card for a part of its tasks, a card in its group, cards of a workspace that is gone, and the column with a group for each task, which goes
- `server/src/contexts/`: a card stands in the group of its tasks, and nothing takes tasks of hidden groups off a card any more
- `server/src/workstreams/found/filing.ts` and `server/src/workstreams/found/list.test.ts`: the group of a task that is new since the last look, by its tracker project
- `server/src/sync.ts` and `server/src/index.ts`: use that

What a rule reaches:

- `server/src/services/preferences.ts` and `server/src/index.ts`: a rule about due tasks keeps to a tracker and a group
- `server/src/activity.ts`: what Recent activity calls such a rule
- `packages/shared/src/types.ts` and `packages/shared/src/schemas.ts`: that kind of rule, and a card without the groups of its tasks
- `packages/shared/src/groups.ts`: a row stands in one group or in none
- `web/src/lib/rules.ts`, `web/src/lib/card-moves.ts`, `web/src/lib/groups.ts` and `web/src/components/CommsView.tsx`: make and name such a rule, and ask for one group

Proof and words:

- `server/src/__tests__/` and `web/src/lib/__tests__/`: the tests of all of this
- `openspec/changes/same-groups-everywhere/specs/same-groups/spec.md`: the scenario about a card of due tasks
- `docs/features.md`: one sentence on these cards
