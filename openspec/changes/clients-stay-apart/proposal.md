## Why

Every client has a website, an API and agents. Where two of them have something of one name, Dusk could make one workstream of both: one client's project "Agents" stood in a row with the other client's repository `agents`, with the tasks of both in it. The plan that sorts the list could not see it, since its question named neither the account of a repository nor the tracker of a project. And what it had joined once stayed joined, since every later question said that this entry stood like that before.

## What Changes

- The question names the account of each repository, and the tracker of each project with the account that works on its tasks, or its team.
- It says that the first guess can be wrong inside an entry too, and that what two owners have is two entries.
- It names each pair of things of two owners that one thread, branch or pull request works for. Only over such a pair can an answer make one thing of what two owners have. Whatever else an answer joins over two owners stays apart.
- What an earlier answer joined without such a pair comes apart at the first look, before any plan is asked, and the plan looks at it anew. What the person put together stays.
- The sentence under the choice of a plan says that the account or team of a project and a repository goes along.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what goes to the plan, how its answer is checked, and what of an earlier answer stands
- `background-tidying`: the sentence beside the choice of a plan

## Impact

- `server/src/workstreams/found/owners.ts`, which the rules use too, says whose something is
- `question.ts`, `answer.ts`, `last.ts` and `plan.ts` beside it
- `TIDYING_DISCLOSURE` in `packages/shared/src/contracts/onboarding.ts`
