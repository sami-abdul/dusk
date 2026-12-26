## Why

A workstream says how it stands in one line, and lists its tasks and pull requests. It does not say how far it is, which agent works on what, who looked at it, or what holds it back and since when. The person opens T3, GitHub, the tracker and Slack one after the other to find out.

## What Changes

- **Builds.** An open workstream shows each piece of work in it: a pull request with the threads that work on it, or a thread at work that has no pull request yet. Each says its stage, who built it, who reviewed it, whether its tests pass, and everything that holds it back.
- **Progress.** Each workstream has a bar, made of the tasks in its tracker. Where that number is not known for sure, there is no bar.
- **Modules.** A workstream shows the smaller builds inside it, down to the thread.
- **What was said.** A matter that waits shows whom it waits on, since when, and each message about it with its channel, date and link. Dusk writes the draft of a reminder, and only the person sends it.
- Nothing is guessed without saying so: no made-up number, and no message that stands under a task without its reason.

The list of workstreams gets the bar and nothing else. All the rest is in the panel.

## Capabilities

### New Capabilities
- `workstream-builds`: the builds, the progress, the modules and the messages of a workstream, and where each of them comes from.

### Modified Capabilities

## Impact

- `packages/shared/src/contracts/found-workstreams.ts` and `workstreams.ts` with their schemas: the shape that the server and the page share. All of it is added, nothing changes its meaning.
- `server/src/t3-host/work-list.ts` and `server/src/workstreams/github.ts`: what T3 and GitHub say of a pull request. `server/src/pulls/`: all of it put together, and what GitHub is asked. `server/src/adapters/`: the rounds of review that some agents write into one.
- `server/src/workstreams/sources.ts`: parents, milestones, modules and days from Linear and Plane.
- `server/src/workstreams/found/`: the answer. It fills in empty values until each part is there, so the page and setup look as before.
- `web/src/components/workstreams/`: the bar in the list, and the builds, modules and messages in the panel.
- A table for what T3 and GitHub said of each pull request, and one for the messages about a matter, which stay after it is settled.
- The panel shows the tracker hierarchy even where there is no build. The sorting plan may suggest a link within that workstream. Only the person can confirm it.
- Review waits use the request date and distinguish teams from individual reviewers.
