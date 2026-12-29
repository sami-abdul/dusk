## Why

Every client has a website, an API and agents. Where two of them have something of one name, Dusk could make one workstream of both: one client's project "Agents" stood in a row with the other client's repository `agents`, with the tasks of both in it. The plan that sorts the list could not see it, since its question named neither the account of a repository nor the tracker of a project. And what it had joined once stayed joined, since every later question said that this entry stood like that before.

## What Changes

- The question names the account of each repository, and the tracker of each project with the account that works on its tasks. When nobody knows that account, it says the team or the initiative that the project is in, and that this is not whose it is.
- It says that the first guess can be wrong inside an entry too, and that what two owners have is two entries.
- It names what one thread, branch or pull request works for at two owners. Only that can an answer make one thing of, and only where it is at least half of what each of the two brings. So one pull request brings no other work of the two along, at once or at a later answer. Whatever else an answer joins over two owners stays apart.
- What came together like that stays together once the pull request is merged, and the next question says so.
- What an earlier answer joined without such a pair comes apart at the first look, before any plan is asked, and the plan looks at it anew. What the person put together stays.
- The sentence under the choice of a plan says that the account, team or initiative behind a project and a repository goes along.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what goes to the plan, how its answer is checked, and what of an earlier answer stands
- `background-tidying`: the sentence beside the choice of a plan

## Impact

- `server/src/workstreams/found/owners.ts`, which the rules use too, says whose something is
- `question.ts`, `answer.ts`, `last.ts` and `plan.ts` beside it
- `TIDYING_DISCLOSURE` in `packages/shared/src/contracts/onboarding.ts`

## When this was filed away

Filed on 29 December, before `workstreams-in-setup`, which wrote "The Agreement Says What Sorting Sends" first and still has open tasks. So the requirement comes into the specs from here, and that change now modifies it with the same words.
