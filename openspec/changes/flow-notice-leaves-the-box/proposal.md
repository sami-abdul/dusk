## Why

An answer from Flow that did not get through comes back with a box in its card: why it came back, what the person chose and what they wrote. A notice says the same for 12 seconds. In a narrow window, such as the one inside T3, the notice lies on that box, so whoever opens the question right away cannot read it.

After a fresh install the folder of the settings file is not there. The pages about Flow and about settings did not say so.

## What Changes

While the box about an answer is in sight, that window has no notice about the same answer. Each window decides for itself. Everywhere else the notice stays as it is, for 12 seconds and with "Open".

`docs/flow.md` and `docs/settings.md` say that the folder may not be there, with the command that makes it. They also say how to open the file, save it and leave, and that somebody whose file is in the other folder goes on with that one.

## Capabilities

### Modified Capabilities

- `flow` says where the notice about an answer that came back is left out.

## Impact

`web/src/lib/flow-sending.ts` and `web/src/components/flow/FlowCard.tsx`, with their tests in `web/src/lib/__tests__/flow-sending.test.ts` and `scripts/e2e-smoke.mjs`. No new setting, no new timer, nothing on the server. Two pages of the guide.
