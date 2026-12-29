## Why

An agent that has finished what it was asked for says so in its own thread, and nowhere else. On the Workstreams page its workstream still reads "Moving" or "Quiet", so finished work waits for days until the person happens to open that thread.

## What Changes

- **A fifth standing, "Done".** A workstream in which an agent has finished something for the person stands right after the ones that need them, also while another agent there is still at work.
- **What is finished.** Each such workstream names the piece of work in one line, how to look at it, where that opens, and since when it waits.
- **Two ways on.** "Looks good" takes it off the list, with Undo, and sends nothing to anybody. "Say what to change" writes to the agent in its own thread, on whichever machine that is.
- **Who decides.** The plan that the person picked says whether something is finished and how to look at it. Before it has answered, and without a plan, only facts count: that the agent reports `DONE`, needs nothing and has no next step of its own, that the person ordered something there and has not written since, and that there is something to look at, such as changed files, a pull request, or a page or a file that the report links.
- **Questions below the line.** Many agents write their questions as a list below `Needs operator:`. Each of them gets its place on a card of the Inbox now, and work with an open question is not finished. No word of the closing block gets lost on the way.
- It ends by itself when the person writes there, when the agent asks something, when a newer piece takes its place, and after 14 days.

No alert and no sound come with it. A pull request that is ready and a task in review stay as they are.

## Capabilities

### New Capabilities
- `finished-work`: what counts as finished work of an agent, where it stands, and how it ends.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/found-workstreams.ts` with its schema, and `packages/shared/src/schemas.ts`: the standing, the finished pieces and the two calls.
- `server/src/workstreams/found/`: the standing and the two calls. `server/src/workstreams/finished/`: the facts, and what the person said of a piece, in a table of Dusk's own.
- `server/src/t3-host/`: how a thread came to its newest message, as T3 says it over the link. The history reader brings no thread into Workstreams, so nothing changes there.
- `server/src/collectors/`: the reader of the closing block, which the Inbox and the first look share.
- `web/src/components/workstreams/`: the tab, the row, the part in the panel, and a dot beside "Workstreams" in the sidebar.

## When this was filed away

Filed on 29 December without the word of the plan, which nothing hands to Workstreams yet. What "Facts Before The Plan" said about it stands in `plan-word-on-workstreams`.
