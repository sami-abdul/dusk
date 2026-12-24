## Why

An agent that has finished what it was asked for says so in its own thread, and nowhere else. On the Workstreams page its workstream still reads "Moving" or "Quiet", so finished work waits for days until the person happens to open that thread.

## What Changes

- **A fifth standing, "Done".** A workstream in which an agent has finished something for the person stands right after the ones that need them, also while another agent there is still at work.
- **What is finished.** Each such workstream names the piece of work in one line, how to look at it, where that opens, and since when it waits.
- **Two ways on.** "Looks good" takes it off the list, with Undo, and sends nothing to anybody. "Say what to change" writes to the agent in its own thread, on whichever machine that is.
- **Who decides.** The plan that the person picked says whether something is finished and how to look at it. Before it has answered, and without a plan, only facts count: how the newest message of the agent ends, whose turn it was, and that files changed.
- It ends by itself when the person writes there, when the agent asks something, when a newer piece takes its place, and after 14 days.

No alert and no sound come with it. A pull request that is ready and a task in review stay as they are.

## Capabilities

### New Capabilities
- `finished-work`: what counts as finished work of an agent, where it stands, and how it ends.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/found-workstreams.ts` with its schema, and `packages/shared/src/schemas.ts`: the standing, the finished pieces and the two calls.
- `server/src/workstreams/found/`: the standing and the two calls. `server/src/workstreams/finished/`: the facts, and what the person said of a piece, in a table of Dusk's own.
- `server/src/t3-host/` and `server/src/collectors/`: the same facts from both ways of reading T3.
- `web/src/components/workstreams/`: the tab, the row, the part in the panel, and a dot beside "Workstreams" in the sidebar.
