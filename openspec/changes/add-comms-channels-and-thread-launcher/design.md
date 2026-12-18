# Design: Multi-Channel Comms Collector and Direct Workstream Launcher

## Multi-Channel Vault Comms

- **Logical deduplication:** Hourly snapshot filenames ending in `-HHMM.md` or `-HHMMSS.md` share a logical stem (`YYYY-MM-DD-<topic>`). The collector keeps only the newest file per logical stem and hashes that stem into the `CommsItem.id` so hourly refreshes update one row in place. `Store.pruneStaleVaultComms` removes old hourly-snapshot rows that are no longer emitted without touching T3 outbound drafts or manually archived active threads.
- **Email sanitization:** Zoho Mail and Gmail vault notes often wrap HTML in `~~~json {"htmlContent": "..."}` or code-fenced MIME blocks. The parser removes `<blockquote>...</blockquote>` quoted reply chains, converts block tags (`<br>`, `</p>`, `</li>`, `</h1..6>`) into newlines, strips remaining HTML tags, decodes common HTML entities, and extracts sender/subject/date metadata.
- **Call summaries:** Call recordings (`channel: call-recording`, `*fathom*.md`, `*transcript*.md`, excluding `*-audio-metadata-*`) extract the intro and summary sections (`## What was said`, `## Summary`, `## Action items`, `## Key takeaways`) while stopping before raw transcript sections (`## Transcript`, `## Full transcript`, `## Raw transcript`).

## Direct New Workstream Launcher

- **Project discovery:** `collectFromT3` queries active non-deleted, non-archived rows from `projection_projects`, applies the exact same SQL and regex exclusion filters used for threads, and persists `T3Project` records in SQLite (`t3_projects`).
- **Safe CLI dispatch:** `startT3Thread` validates `projectId` (`THREAD_ID_RE`), optional `providerInstanceId` and `model` (`IDENT_RE`, requiring both together when either is supplied), optional `worktree` and `branch` (`GIT_REF_RE`, rejecting `..`, leading `-`, and whitespace), strips control characters from `title`, and pipes the message via stdin (`-`) with a 60s timeout and EPIPE guard.
- **Exclusion enforcement:** `POST /api/threads/start` checks `isProjectExcludedById` and `isExcludedThreadTitle(config, title)` before spawning `t3 thread start`.
- **Voice-enabled launcher UI:** `NewWorkstreamModal` lets the operator pick a project, choose either the project default or any subscription slot + model, optionally launch in a fresh git worktree, and dictate the opening prompt locally through `useVoiceRecorder`.
