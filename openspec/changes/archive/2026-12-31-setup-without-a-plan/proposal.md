## Why

When T3 lists plans, the only way to leave setup without choosing one is Skip. That also stops Dusk renewing a connection the person made.

## What Changes

Let people finish without a plan, remember that answer even after Skip, distinguish it from keeping an active plan, and keep a local T3 connection after Skip.

## Capabilities

### Modified Capabilities

- `onboarding` offers a second button beside the main action.
- `background-tidying` respects a decision to go without a plan.
- `t3-environments` renews a connection the person made during setup.

## Impact

Setup, its saved preferences, the Needs You reminder and local T3 pairing change together.

- `web/src/components/onboarding/` shows and tests the two answers.
- `packages/shared/src/contracts/onboarding.ts`, `packages/shared/src/contracts/onboarding.schema.ts` and `server/src/onboarding/` carry the choice between windows and across restarts.
- `server/src/index.ts` and `server/src/services/automation.ts` check it before asking again. `server/src/t3-host/routes.ts` keeps a connection.
- `server/src/__tests__/setup-consent-binding.test.ts`, `server/src/__tests__/onboarding.test.ts` and `server/src/__tests__/t3-host.test.ts` cover the saved answer, scan and connection.
- `server/src/__tests__/maintenance-plans.test.ts` checks both reminders and Tidy now when the person declines.
- `README.md` and `docs/settings.md` explain how to choose later.
