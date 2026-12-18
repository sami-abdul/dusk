# Design: Warm Persistent Voice Worker, Frontend Code-Splitting, and Automated UI Smoke Tests

## Warm Persistent Voice Worker

- **Protocol:** `voice/transcribe.py --worker` loads `WhisperModel` once, emits `{"ready": true, "model": "..."}` on stdout, and processes newline-delimited JSON requests `{"id": "...", "wav_path": "..."}` with single-line JSON responses `{"id": "...", "text": "...", "language": "...", "duration_seconds": ..., "model": "..."}` or `{"id": "...", "error": "..."}`. All stray third-party library logs stay off stdout.
- **Lifecycle:** `VoiceService` starts the worker lazily on the first transcription call so idle startups consume zero extra RAM. An idle timer (`15 minutes`, configurable for tests) gracefully shuts the worker down via `{"cmd": "shutdown"}` followed by `SIGTERM` / `SIGKILL` (`.unref()`).
- **Resilience & Security:** Preserves concurrency cap 1 (`VoiceBusyError`), `0700` temp job directories, and hardened `ffmpeg` flags (`-protocol_whitelist file -vn -sn -dn -t 120 -fs 10485760`). If a job times out after 60s or the worker exits unexpectedly, the pending promise rejects cleanly and the worker is killed so the next dictation spawns a fresh worker. `voice.close()` runs in Fastify's `onClose` hook.

## Frontend Code-Splitting

- Keep `InboxView` eager as the default route; lazy-load `WorkstreamsView`, `CommsView`, `HealthView`, `CommandPalette`, `ActivityDrawer`, and `NewWorkstreamModal` via `React.lazy` + `<Suspense>`.
- Configure Vite `manualChunks` separating `react-vendor`, `motion-vendor`, and `icons-vendor` so every emitted chunk stays well under Vite's 500 kB threshold.

## Automated Headless Browser UI Smoke Tests

- `scripts/e2e-smoke.mjs` boots an isolated in-memory Fastify instance on `127.0.0.1:0` seeded strictly with synthetic fixtures, launches headless Chrome via CDP (`--remote-debugging-port=0`, isolated temp profile), and asserts zero console/page errors, tab persistence (`Snoozed`), workspace filtering, Markdown `<ol start>` rendering, Activity drawer, Command Palette, Workstreams PR badges + New Workstream modal, Comms channel filters, Health dual quota bars + failover CTA + tracker due filters, dark theme toggle, and mobile (`390x844`) drill-in/back navigation.
