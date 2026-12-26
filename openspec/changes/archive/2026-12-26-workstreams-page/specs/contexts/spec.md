## REMOVED Requirements

### Requirement: Every Workstream Belongs to a Context
**Reason**: a workstream belongs to a group of the found list, and the person moves it there.
**Migration**: a context from the settings file is a group with the same ID. `Put The Work In Order` in `workstreams-page` moves work between groups.

### Requirement: Workstreams Follow Their Context
**Reason**: hiding a context hides the group with the same ID.
**Migration**: `Hidden Work Goes On` in `workstreams-page`.
