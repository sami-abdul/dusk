## Context

Screen 3 of setup lists T3 subscriptions that can run background tidying. Its quota and health came from `store.listSubscriptions()`, which the sync fills from the Wattson kit's `usage/readings.jsonl`. Without the kit every plan's status is `unknown`, and the healthy rule required status `ok`, so no plan was healthy and setup turned rules-only on.

T3's own client reads quota from `server.getConfig` (and the `subscribeServerConfig` stream): each entry of `providers` carries `status` (`ready`, `warning`, `error`, `disabled`), `auth.status` (`authenticated`, `unauthenticated`, `unknown`) and an optional `usageLimits` of `{checkedAt, windows[], needsUsageAccess?, unavailable?}`, where each window has `kind`, `label`, `usedPercent` (0 to 100) and `resetsAt`. `usage.limits` is only a keyboard command on T3's Usage page, and `server.getUsageSummary` returns token and cost buckets, not quota. This was read from T3's shipped client JavaScript and confirmed by a read-only check on the operator's MacBook.

## Goals / Non-Goals

**Goals:** a newcomer with only T3 sees real quota and a picked plan; no rules-only path; failover and a Needs You card when nothing can serve.

**Non-Goals:** reading quota from machines other than this device (tidying runs the local CLI); changing how the kit's subscriptions feed Health.

## Decisions

- **One planner for setup and runtime.** `services/maintenance-plans.ts` builds candidates from the provider catalog, T3's provider status and limits, and the kit readings as a fallback, and ranks them. The scanner and the automation service both use it, so the plan setup preselects is the plan the runtime would pick. Rejected: keeping the rule inside the scanner, because the runtime would drift from it.
- **T3 first, kit second, never guess.** A window's `usedPercent` from T3 wins. The kit reading is used only for a provider T3 gave no windows for. With neither, headroom is null and the plan is not unhealthy for that reason. `needsUsageAccess` and `unavailable` turn into a short reason.
- **Health.** A plan can serve unless T3 says it is disabled, in error, signed out, or a window is at 100%, or, without T3 status, the kit says signed out or exhausted. Low room (under 25%) ranks it lower but does not stop it serving.
- **Ranking.** Plans with known room of at least 25% by room left, then plans whose room is unknown, then plans with low room by room left, then plans that cannot serve. T3's order breaks ties. The first plan that can serve is the default.
- **Read through the paired session.** `RpcClient.providerLimits()` calls `server.getConfig`, the call the client already makes in `check()`, and keeps only the provider fields above. The planner caches the answer for a minute. With no paired local session the planner uses the catalog and the kit alone.
- **Contract.** `MaintenanceModelConfig` becomes `{providerInstanceId, model, effort}`. The server's record parser maps a stored `{rulesOnly: true}` to null and strips `rulesOnly: false`, so old drafts and committed records load. `smartDefault` is null only when no plan exists.
- **Runtime.** Before each task the automation service asks the planner for the plan to use. With no plan saved, it saves the planner's pick and a note. When the saved plan cannot serve, it uses the next plan with room for that pass and notes it. When none can serve, the fixed rules still run, model calls are skipped, and one `auto-health:maintenance-plan` card is raised; it closes when a plan can serve again. The note is `providerNote` on the automation settings, shown in Settings.

## Risks / Trade-offs

- `server.getConfig` is large. Cached for a minute and read only on scans and task runs.
- A provider T3 does not report usage for falls back to the kit or to unknown, which ranks below known room. That keeps a plan with visible room ahead of one Dusk cannot see.
