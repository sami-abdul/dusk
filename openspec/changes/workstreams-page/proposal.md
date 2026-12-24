## Why

The Workstreams page shows one row for each repository and each tracker project, with counts. It does not say where a piece of work stands, what comes next or whom it waits on, and it cannot be put in order: a row can only change its workspace. People think in work such as "Website relaunch", which lives in two repositories and a part of a tracker project at once.

## What Changes

- The page lists the workstreams that `find-workstreams` finds, in groups. Inside a group those that need the person come first, then moving ones, then those that wait on someone. Quiet ones are folded into one line with their count and names.
- One row says the name, where it stands, the next step, whom it waits on and when it last moved.
- A press opens a row for its tasks and pull requests, with the review labels "Review by you" and "Waits on <name>".
- What belongs to a group and to none of its workstreams is one quiet line at the end of the group.
- A panel at the right, as in Comms: what it is, where it stands, what waits on the person and on others, the next step, and where it lives. In a narrow window it opens over the page, on a phone a press on a row opens one page with all of it.
- The person says in their own words what a workstream or a group is about and what belongs to it. It stands first in the panel, saves by itself, and Dusk reads it when it sorts.
- Rename, pin, merge, move to a group, new group, hide a group, and move a repository or a project. They are in one menu behind three dots, on a right-click, on keys, and by dragging. Every change can be taken back.
- Dismiss takes a workstream off the list for one of three reasons: out of date, a duplicate of another one, or wrong. The foot of the page lists the dismissed ones and brings any of them back.
- The page says who sorted the list, that it is being sorted, and what is missing: a plan, a machine, a tool that waits for a new sign-in.
- No T3 threads on the page. Open asks are a number that leads to Needs you.
- The older board leaves, with its filters and its workspace menu. While nothing was looked for yet, the page says how work gets there.

## Capabilities

### New Capabilities
- `workstreams-page`: the list, the row, the panel, the changes and what the page says about the finding.

### Modified Capabilities
- `tracker-workstreams`: the board of tracker projects and its filters make room for the page.
- `contexts`: a workstream belongs to a group of the found list, not to a context picked on the older board.
- `command-inbox`: Workstreams shows what the person works on, where it showed the projects of the trackers.

## Impact

- `web/src/components/workstreams/`: the parts of the page. `web/src/lib/workstreams-list.ts`: its rules without a screen
- `web/src/components/CommandPalette.tsx`: the search of the app finds workstreams
- Reads and changes through `web/src/lib/found-workstreams-api.ts` from `find-workstreams`
- The loading skeleton, the shortcut guide with `docs/shortcuts.md`, the smoke test, the capture script, `docs/features.md` and `DESIGN.md`
