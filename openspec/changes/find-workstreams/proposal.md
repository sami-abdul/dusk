## Why

Dusk shows one row for each T3 project and one row for each linked machine. A person who runs ten pieces of work on one linked machine sees a single row with that machine's name. Repository names stand where the name of the work should be. So the list does not show what the person is working on.

## What Changes

- Dusk finds workstreams: one row for each thing the person works on, sorted into groups such as a client or a product. It reads the threads, projects and repositories that every connected T3 sends, and the projects in Linear and Plane.
- Rules sort them first, without a model. Once the person has agreed to a plan, that plan sorts and names them once, from names, numbers and what the person wrote about their work. No message ever goes out for this.
- A workstream carries the name a person would use for it. It is never a repository, a slug or a machine, and no row says "No project".
- What the person changes stays through every later look: a name, a group, a merge, a move, a pin.
- The person writes a context for a workstream or a group in their own words, and it counts more than titles when Dusk sorts. They dismiss a workstream that is out of date, a duplicate or wrong, and it stays away.
- Each workstream says where it stands, what comes next, whom it waits on, and how many asks of it are open in the Inbox.
- Later, cards and conversations go under the group of their thread's workstream, so the filter in the menu shows the same groups.

## Capabilities

### New Capabilities
- `found-workstreams`: how workstreams are found, named, kept and changed, and the calls that setup and the Workstreams page read them with.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/found-workstreams.ts` with its schema: the shape that the server, setup and the page share
- `server/src/workstreams/found/`: reading, rules, the plan's part, storage and the routes under `/api/workstreams`
- `server/src/t3-host`: the project, repository, branch, pull requests and origin that T3 already sends with each thread are kept
- `web/src/lib/found-workstreams-api.ts`: the calls for setup and the page, which other changes build
- The tracker board under `/api/workstreams/tracker` stays as it is until the new page replaces it
