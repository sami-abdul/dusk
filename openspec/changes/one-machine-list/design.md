## Context

PR 19 added the list of every T3 machine below the old map on step 2, and added other paired machines to the snapshot read with the history reader. Both left a seam: two lists on one screen, and a machine merged into a project of the same name.

## Decisions

- **One list, built from the step's machines first.** The rows start with the machines the step already has (this device, paired machines, or the samples in a replay), so the list renders before the server answers and with no server at all. When the setup map arrives, its linked and tailnet machines are added below, with Pair or Pair with code. A paired machine keeps the step's route buttons and include toggle; its route choice is what the old map saved, so nothing about saving changes. Rejected: building the list from the server map only, because a replay and a first run before pairing would show nothing.
- **The include toggle is the row's name area.** A button cannot hold the route buttons, so the name and status form one button and the routes sit below it, as the old map's cards did.
- **A colliding machine gets `ws:<slug>:machine`.** Slugs never hold a colon, so the ID cannot match a project. Only a machine whose plain ID matches a project changes; every other machine keeps `ws:<slug>`, the ID the reader-less snapshot has always used, so saved names and merges still find it. Its label reads "<name> machine" so the two workspaces can be told apart. Rejected: giving every machine a new ID, because saved choices for machine workspaces from the reader-less snapshot would stop applying, which would need a migration.
