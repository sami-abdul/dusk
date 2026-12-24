## REMOVED Requirements

### Requirement: Workstreams Come From the Trackers
**Reason**: a row for each tracker project is not what a person is working on. `workstreams-page` lists the found workstreams, each with the tasks and pull requests that belong to it.
**Migration**: the reading of the trackers stays. The page gets its tasks and pull requests through `found-workstreams`.

### Requirement: Search and Filter Workstreams
**Reason**: the page has tabs by standing and one search over everything a workstream holds.
**Migration**: `Find And Narrow` in `workstreams-page`.
