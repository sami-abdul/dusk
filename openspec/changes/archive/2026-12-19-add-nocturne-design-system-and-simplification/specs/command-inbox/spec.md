## ADDED Requirements

### Requirement: Nocturne Cool Visual World and Urgency Color Coding
Command Inbox SHALL default to the cool dark "Nocturne" theme (while honoring `?theme=` and saved user choice for the cool light "Ice" theme), SHALL self-host Inter Variable, Mona Sans Variable, and Geist Mono Variable without serif headings or external font CDN requests, SHALL render a cool sapphire/violet/cyan ambient radial aura behind glass surfaces (shifting to rose when urgent asks are open), and SHALL color-code every open inbox card by urgency tier (crimson-rose Urgent with pulsing beacon, amber High, ice-blue Normal, muted Low) plus independent deadline countdown chips while respecting `prefers-reduced-motion`.

#### Scenario: Operator opens Command Inbox with an urgent ask and a due-soon ask
- **WHEN** Command Inbox loads with no saved theme preference and open cards contain an urgent ask and a card due in 2 hours
- **THEN** the root element activates `.dark` ("Nocturne") and `data-queue-tone="urgent"`, the urgent card renders with a crimson capsule, glowing dot, and `"Urgent"` label, and the due-soon card displays an amber countdown chip under the `Due` section

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in workspace; `Workstreams` counts `needs_you` and `failed` streams in workspace; `Comms` counts unarchived `needs_reply` items plus `pending_review` drafts without an open `outbound_draft` card in workspace (using full-table server counts); `Health` counts global faulty connectors and signed-out subscriptions only.

#### Scenario: Switching workspace filters updates Needs you, Workstreams, and Comms badges accurately
- **WHEN** the operator switches the workspace tabs from `All` to a single workspace
- **THEN** the `Needs you`, `Workstreams`, and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
Command Inbox SHALL remove buried-turn counters, buried filters, and buried-turn dividers across the inbox; SHALL group open cards strictly under `Urgent`, `Due`, and `Waiting` headers; SHALL group `WorkstreamsView` under `Blocked on you`, `Running`, `Waiting`, and collapsed `Idle` without compaction risk chips, quota/failover bars, or empty 3-column placeholders; and SHALL simplify `HealthView` to surface faulty connectors and re-authentication issues without subscription quota bars or tracker tables while tucking Push, Voice, and Rules settings cleanly.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is `signed_out`, even if a subscription is at 100% weekly quota
- **THEN** the Health left-rail badge is hidden, no crimson top alert banner appears, and `HealthView` shows a calm authenticated-accounts summary without quota bars
