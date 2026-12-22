## Context

`loadConfig` returns `DEFAULT_WORKSPACES` when `workspaces.json` names none, at every start. Nothing records which defaults an inbox started with, and cards, comms, workstreams, hidden contexts and context assignments are stored under workspace IDs.

## Decisions

- **Which inbox is new.** At the first start of this version, a database file that already exists belongs to an existing inbox: any version that ran before created it, during setup or after. A database created by this start is new, and so is a file that holds no tables yet. A new database gets the mark in one transaction before any other table, so a first start that stops part way through its migrations is still new on the next start. The answer is stored in the `meta` table as `starting_workspaces` (`original` or `work-personal`) and read at every later start, so it never changes after that. Rejected: deciding from rows such as cards or setup state, which an inbox in the middle of setup may not have yet; and moving existing inboxes to the new names, which the operator has not asked for.
- **One place.** Both sets live in `config.ts` as `ORIGINAL_WORKSPACES` and `STARTING_WORKSPACES`. The operator changes names in `workspaces.json`, as before.
- **Fallback.** `fallbackWorkspaceId(config)` returns the workspace marked `fallback`, else the second, else the first. The original set has no mark, so existing inboxes route exactly as before. Work carries the mark, so a new install does not send unmatched threads and host alerts to Personal.
- **Work and Personal.** Work has no title patterns, takes both Linear and Plane, and is not isolated. Personal keeps the old Personal patterns and stays isolated, with ID `personal`.

## Risks

- A database copied to a new machine keeps its set, which is what the owner would expect.
- A server started with an in-memory database, as tests do, counts as new.
