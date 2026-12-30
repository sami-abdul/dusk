## Decisions

Keep only a price signal from T3 sign-in details. A metered account overrides any usage reading. For unclear accounts, count only a session or week for the whole plan from T3 or the kit. Share the decision between runs and pages. Older lists without the optional signal cannot promise a fallback.

Keep manual picks separate from automatic moves. While T3 first checks the plans, use the saved pick and wait quietly before suggesting one. A custom destination overrides a subscription. An unknown destination or sign-in gives no evidence either way. Recheck the replacement before each send against the latest list from T3.

## Files

- `server/src/t3-host/provider-limits.ts` reads the price signal. `packages/shared/src/contracts/onboarding.ts` carries the decision for `server/src/services/maintenance-plans.ts`, `server/src/services/automation.ts`, `web/src/components/tidying/plans.ts` and `web/src/components/tidying/PlanCards.tsx`.
- `server/src/__tests__/maintenance-plans.test.ts` and `web/src/components/tidying/__tests__/plan-cards.test.tsx` cover moves and card text. The original `server/src/__tests__/setup-consent-binding.test.ts` covers disconnected setup. Mark the fixed-price test plans in `web/src/components/onboarding/__tests__/fixtures.ts`, `server/src/__tests__/comms-summaries.test.ts`, `server/src/__tests__/onboarding.test.ts`, `server/src/__tests__/pick-bound-to-profile.test.ts`, `server/src/__tests__/profile-cache-fallback.test.ts`, `server/src/__tests__/t3-comes-later.test.ts`, `server/src/__tests__/t3-own-plans.test.ts` and `server/src/__tests__/tidying-send-gate.test.ts`.
- `README.md` and `docs/settings.md` explain when tidying waits.
