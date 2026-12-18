## Tasks

- [x] Add persistent `--worker` JSON-lines mode to `voice/transcribe.py` while keeping single-shot CLI mode intact
- [x] Upgrade `server/src/services/voice.ts` with lazy warm worker lifecycle, idle auto-shutdown, timeout recovery, and `close()` wired into `server/src/index.ts`
- [x] Surface `warm` status on `voiceStatus` in `types.ts` and `HealthView.tsx`
- [x] Lazy-load secondary views and modals in `web/src/App.tsx` and configure `manualChunks` in `web/vite.config.ts`
- [x] Build zero-dependency headless Chrome CDP UI smoke suite in `scripts/e2e-smoke.mjs` and wire `"test:ui"` in `package.json`
- [x] Add unit tests for `VoiceService` worker lifecycle, benchmark cold vs. warm transcription latency, run `pnpm test` + `pnpm test:ui` + `impeccable shot` visual check + privacy scan + `max`-lane `review-loop`
