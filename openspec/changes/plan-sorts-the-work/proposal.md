## Why

Rules can tie a repository to a thread by a name or an issue key. They cannot know that two names mean one thing, what a repository without a thread is about, or what a person would call it. So the list that the rules make still reads like a list of repositories. A plan the person already pays for can read it as a colleague would.

## What Changes

- The plan that the person let sort their work gets the rules' list as a first guess, once for each look, and gives back which rows belong together, what each is called and which group each is in. No other plan stands in for it.
- It gets names and numbers only: titles of threads, tasks and pull requests, names of groups, workstreams, projects and repositories, and how much is open in each. No message, link, address, sign-in name, folder or ID of ours goes along. A group that the person hid stays out, and a ceiling holds the size.
- Its answer is checked like a stranger's. What is wrong in it falls back to the rules row by row, so one bad row costs one row.
- What the settings file names itself stays in its group, nothing crosses the border of an isolated one, two clients never share a row, and what the person changed is settled before the plan is asked.
- What the plan said the last time still holds at the next look, also when no plan can answer then. Work that nothing changed keeps its name and its group.
- When no plan sorted the list, one sentence says why: none picked, no agreement, tidying off, no room, signed out, or no answer that could be read.

## Capabilities

### New Capabilities

### Modified Capabilities
- `found-workstreams`: what a plan is asked, what counts of its answer, and what the list says without one. The capability itself comes with the change `find-workstreams`.

## Impact

- `server/src/workstreams/found/`: the question, the check of the answer, the last answer laid over today's list, the one way to ask, and one function for what the settings file names itself, which cards can share
- `server/src/services/automation-llm.ts`: an answer with words around it, or one that breaks off, reaches the caller's own check. Tidying refuses such an answer as before.
- `server/src/workstreams/found/service.ts` calls it. That is part of `find-workstreams`.
