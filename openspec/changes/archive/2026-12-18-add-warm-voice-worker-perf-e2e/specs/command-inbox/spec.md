## ADDED Requirements

### Requirement: Warm Persistent Local Voice Worker
The local transcription service SHALL support a lazy persistent `faster-whisper` worker process that loads the model once per active session, matches requests by unique job ID over newline-delimited JSON, auto-recovers after crashes or 60-second job timeouts, shuts down automatically after idle inactivity, and terminates cleanly on server shutdown while preserving single-shot CLI mode and concurrency/ffmpeg safety limits.

#### Scenario: Second dictation reuses loaded model without reloading
- **WHEN** two consecutive audio dictations are sent to `VoiceService`
- **THEN** the first call lazily starts the worker and loads the model once, and the second call transcribes through the same warm worker process with substantially lower latency

### Requirement: Code-Split Frontend Bundles and Headless UI Smoke Tests
The web production build SHALL split vendor chunks and lazy-load secondary views and dialogs so no emitted JavaScript chunk exceeds 500 kB, and the repository SHALL include a repeatable headless browser smoke test (`pnpm test:ui`) verifying core desktop and mobile flows against synthetic in-memory fixtures with zero console or page errors.

#### Scenario: Automated UI smoke test validates core views and mobile navigation
- **WHEN** `pnpm test:ui` runs against the built frontend and an isolated in-memory server
- **THEN** headless Chrome verifies Inbox tab persistence, workspace filtering, Activity drawer, Command Palette, Workstreams + New Workstream modal, Comms filters, Health quota/tracker controls, dark theme toggle, and mobile `390x844` drill-in with zero console or page errors
