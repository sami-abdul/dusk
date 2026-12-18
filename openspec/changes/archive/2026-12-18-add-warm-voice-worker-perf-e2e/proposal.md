# Change: Warm Persistent Voice Worker, Frontend Code-Splitting, and Automated UI Smoke Tests

## Why

1. **Cold voice dictation latency:** Each dictation currently spawns a fresh Python process and reloads the `faster-whisper` model from disk, adding avoidable cold-start latency on every press of the mic or Spacebar.
2. **Large monolithic JS bundle:** The Vite production build emits a single ~908 kB JS bundle, triggering Vite's >500 kB chunk warning and forcing mobile browsers to parse secondary views (`Workstreams`, `Comms`, `Health`, modals) before rendering `Needs you`.
3. **No automated browser regression suite:** Backend logic is well tested with Vitest, but UI regressions such as tab snap-back, modal focus/Escape handling, workspace filtering, theme toggling, and mobile drill-in currently rely only on manual screenshot checks.

## What Changes

- Add persistent `--worker` JSON-lines mode to `voice/transcribe.py` that loads `WhisperModel` once and serves transcription jobs over stdin/stdout while keeping single-shot CLI mode intact.
- Upgrade `VoiceService` in `server/src/services/voice.ts` to manage the persistent worker lazily on first dictation, auto-restart on crash or job timeout, shut down cleanly after 15 minutes of idle time to reclaim RAM, report `warm` status, and terminate cleanly in Fastify's `onClose` hook.
- Lazy-load secondary views and dialogs (`WorkstreamsView`, `CommsView`, `HealthView`, `CommandPalette`, `ActivityDrawer`, `NewWorkstreamModal`) in `web/src/App.tsx` and configure Vite `manualChunks` (`react-vendor`, `motion-vendor`, `icons-vendor`) in `web/vite.config.ts` to eliminate the >500 kB bundle warning.
- Add a zero-dependency headless Chrome CDP UI smoke test suite in `scripts/e2e-smoke.mjs` wired to `pnpm test:ui` using isolated `:memory:` SQLite and synthetic fixtures.

## Impact

- Affected specs: `command-inbox`
- Affected voice & server code: `voice/transcribe.py`, `server/src/services/voice.ts`, `server/src/types.ts`, `server/src/index.ts`, `server/src/__tests__/core.test.ts`
- Affected web & tooling code: `web/vite.config.ts`, `web/src/App.tsx`, `web/src/lib/types.ts`, `web/src/components/HealthView.tsx`, `scripts/e2e-smoke.mjs`, `package.json`
