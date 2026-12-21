## 1. Backend T3 Provider Catalog, Effort Dispatch, and Runtime Requests
- [x] 1.1 Implement `server/src/services/provider-catalog.ts` and `GET /api/providers/catalog`
- [x] 1.2 Extend `t3-dispatch.ts`, `/api/threads/:id/configure`, and `/api/threads/start` to accept and forward validated effort options
- [x] 1.3 Implement `server/src/collectors/t3-runtime-requests.ts` and `server/src/collectors/t3-sign-in-links.ts` with automatic completion resolution

## 2. Unified Extensible Background Automation Service and Backend QA Hardening
- [x] 2.1 Implement `card-dedup.ts`, `automation-llm.ts`, and `automation.ts` with `reconcile_cards`, `reconcile_comms`, and `triage_degraded_health`
- [x] 2.2 Expose `GET/PATCH /api/automation/settings` and `POST /api/automation/run` with scheduler lifecycle management
- [x] 2.3 Harden `/reply`, `/status`, `/comms/:id/confirm`, T3 SQL coverage, deadline parser, remaining-decision recalculation, and corrupt/partial health-file resilience

## 3. Frontend Chat UX, Model/Effort Picker, Settings, Feedback, and QA Hardening
- [x] 3.1 Wire persistent `useMessageQueue` outbox store, `OptimisticChatRows`, `ComposerEdgeBanners`, `SecretRequestBanner`, and live queue outbox badges
- [x] 3.2 Wire 3-column `ModelEffortPicker` across `PromptComposer`, `WorkstreamsView`, `NewWorkstreamModal`, and `AutomationSettingsView`
- [x] 3.3 Wire `CardGlassToaster`, `useActionFeedback` spinners/confirmations, redundant tracker `Decisions` suppression, and Health left-rail badge parity
- [x] 3.4 Wire scoped draft/attachment/voice persistence, missing-target guards, workspace-aware palette jumps, tabpanel a11y, compact dock scrolling, and modal focus traps

## 4. Verification, Review, and Deployment
- [x] 4.1 Pass `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui`, and `openspec validate --strict`
- [x] 4.2 Verify zero edits to stock `liquid-glass/` and `ui/`, zero chunks > 500 kB, and visually inspect live screenshots
- [x] 4.3 Open PR #11, complete cross-provider adversarial review to approval, squash-merge, deploy live, and verify live endpoints
