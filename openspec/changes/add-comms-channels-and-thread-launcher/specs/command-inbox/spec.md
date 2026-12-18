## ADDED Requirements

### Requirement: Multi-Channel Vault Communications with Snapshot Deduplication
The vault communications collector SHALL ingest recent WhatsApp, Missive, Email (Zoho Mail and Gmail), and Call summary files from the configured vault meetings directory, SHALL deduplicate hourly snapshot files by logical date-and-topic stem so only the newest snapshot appears per conversation, SHALL strip HTML tags and quoted reply chains from email bodies, SHALL extract summary sections without raw transcript walls from call recordings, and SHALL skip internal draft files, GitHub rollups, and audio metadata notes.

#### Scenario: Hourly Missive snapshots collapse to one fresh item
- **WHEN** multiple hourly Missive snapshot files exist for the same date and conversation
- **THEN** only the newest snapshot is stored and displayed under `Comms & Drafts`
- **AND** superseded hourly snapshot rows from earlier syncs are pruned

#### Scenario: Operator filters communications by channel and keyword
- **WHEN** an operator types a query or selects a channel filter (`WhatsApp`, `Missive`, `Email`, `Calls`) in `CommsView`
- **THEN** the communications list filters live with accurate channel counts while preserving pending outbound draft confirmation gates

### Requirement: Direct New Workstream Launcher
Command Inbox SHALL expose active non-excluded T3 projects in the live snapshot and SHALL provide an authenticated, policy-enforced `POST /api/threads/start` endpoint and modal UI (`NewWorkstreamModal`) allowing operators to start a new T3 workstream with project selection, optional provider/model override, optional git worktree/branch, and local voice dictation.

#### Scenario: Excluded project or invalid git ref is rejected
- **WHEN** a request attempts to launch a workstream against an excluded project or passes a flag-like git ref or mismatched provider/model pair
- **THEN** `POST /api/threads/start` rejects the request with HTTP `403` or `400` without spawning `t3`
