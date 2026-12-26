## Why

A workstream is to show how far it is, and which smaller builds are in it. Dusk cannot count that today. A browser sign-in brings open tasks only. A key brings the finished ones too, but not those that Linear archived by itself some months after they were done. And no task says which one it is a step of, which milestone or module it is in, or when it was made, begun and done.

## What Changes

- Each task of Linear and Plane says its parent, its milestone or module, and the days it was made, begun and done. This holds with a key and with a browser sign-in. Plane does not know when work began.
- Dusk knows every task of a project, however it ended and however old it is, or says that it does not. A count is never made from a part.
- Only projects that are in a workstream are read for this, each whole once, and after that only what moved. Nothing is asked while no page is open.
- Archived tasks are only counted. They show nowhere as open work.

## Capabilities

### New Capabilities
- `workstream-tasks`: what Dusk knows of the tasks in a project of Linear or Plane, and how it gets that without asking for all of it again and again.

### Modified Capabilities

## Impact

- `server/src/workstreams/whole.ts`, new: the tasks of a project from its first day on. `service.ts` and `routes.ts` hand them to the found list, which makes the bars of it in another change.
- `server/src/workstreams/sources.ts`, `server/src/connectors/sign-in/`, `server/src/collectors/signed-in-trackers.ts`: the new fields, and the reading of whole projects.
- A browser sign-in in Plane asks for more, always only to read: the archived work items of a project, its modules with what is in them, and how many work items each project has. No new permission.
- No change to a screen, to settings or to the database.
