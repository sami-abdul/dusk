## Why

Tidying and sorting run on a plan that the person picked, and they cannot talk to it. When two clients' work stands in one row, or a card should wait until Monday, they have to find the button for it, if there is one. What they put right once can come back the next time, because nobody told the plan why.

## What Changes

- A conversation with the maintenance agent, on every page and the same on every device. The person writes what is wrong or what they want, and it is done.
- The plan of tidying reads the words together with what the app knows, each thing under a short ID, and answers with changes from a fixed list. The server checks each of them and does it as if the person had pressed the button: it stays over every later sorting, stands in Recent activity and can be taken back, one by one or all of an answer.
- Cards: put off, done, open again, hide, always hide, priority, to another workstream. Workstreams and groups: rename, describe, move, pin, merge, dismiss, bring back, make new ones, and move a project, a repository, a thread or a task between them. Tidy now, and find again.
- What only a tool can do goes to an agent in T3, as from the box of a card without a thread.
- What the person says about their work in general is remembered word for word and goes along with every question to a plan. Settings shows these sentences, each to change or to remove.
- It never writes to a person, approves, answers an agent, deletes, signs in, or changes who may use the app. It says so and opens the right place.

## Capabilities

### New Capabilities
- `maintenance-agent`: the conversation, what the agent may do and how it is checked, taking back, and what is remembered

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/maintenance.ts`: what the page and the server say to each other
- `server/src/maintenance/`: the question, the check of its answer, the conversation, what is remembered. `hand.ts` is what a part of the app gives it: the cards here, the workstreams in `server/src/workstreams/found/`
- `web/`: the conversation at the right of every page, its button and its key, "Tell the maintenance agent", and the remembered sentences in Settings
