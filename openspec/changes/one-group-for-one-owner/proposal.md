## Why

Dusk knows whose most things are by now, and still put some workstreams of a client under "Personal", or under a group that is only called after a folder or a product of that client. So one client had two groups in the list, and a third part of their work stood with the person's own. The second look at that change also found names that two clients share and that nobody can be named for, which still went to one of the two.

## What Changes

- A workstream that is all of one known owner stands in the group of that owner. A group that the person made, that the settings file has, or that the tracker has over its projects stays as it is. Somebody who works for one client only keeps the groups that folders make.
- While a client has a group in the list, nothing of theirs is with the person's own, also when it was filed in a group that is too small for the list.
- A group is called as the person writes it before their titles, and not as an account is called.
- What can be anybody's joins neither of two owners who have its name, also when the name has two words, when it goes on after that name, and when it is what several projects begin with.
- A group of the settings file that is called like an account says whose the projects in it are. One task that was named by the way no longer does.
- "In progress", "On hold" and a sprint are no owners, and a folder or the person's own repository does not tie two owners.
- A workstream's name never repeats its group at the start (unless the person gave that name), and names are unique within each group rather than over the whole list.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: which group a workstream of a known owner stands in, what a group is called, and how names avoid repeating their group within a group.

## Impact

- `server/src/workstreams/found/rules.ts`, `owners.ts`, `groups.ts`, `names.ts`, `last.ts`, `answer.ts`, `look.ts` and `question.ts`.
- Some workstreams move to another group or lose a repeated group prefix at the next look. Where the person moved or named one themself, it stays.
