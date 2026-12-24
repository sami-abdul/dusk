## Why

Rules can tie a repository to a thread by a name or an issue key. They cannot know that two names mean one thing, what a repository without a thread is about, or what a person would call it. So the list that the rules make still reads like a list of repositories. A plan the person already pays for can read it as a colleague would.

## What Changes

- The plan that the person let sort their work gets the rules' list as a first guess, once, and gives back which rows belong together, what each is called and which group each is in.
- It gets names and numbers only: titles of threads, tasks and pull requests, names of projects and repositories, and how much is open in each. No message, link, address, sign-in name, folder or ID of ours goes along. A group that the person hid stays out, and a ceiling holds the size.
- Its answer is checked like a stranger's. What is wrong in it falls back to the rules row by row, so one bad row costs one row.
- Groups of the settings file stay, nothing crosses the border of an isolated one, and what the person changed is settled before the plan is asked.
- Work that nothing changed keeps the name it had.
- When no plan sorted the list, one sentence says why: none picked, no agreement, tidying off, no room, no answer, or an answer that could not be read.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what a plan is asked, what counts of its answer, and what the list says without one. The capability itself comes with the change `find-workstreams`.

## Impact

- `server/src/workstreams/found/plan.ts` and the files beside it: the question, the check of the answer, and the one way to ask
- `server/src/services/automation-llm.ts`: a caller can give an answer more time
- `server/src/workstreams/found/service.ts` calls it. That is part of `find-workstreams`.
