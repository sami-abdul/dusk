## Why

When a plan gives no answer about somebody who waits, tidying leaves that person alone for six hours. A press on "Tidy now" did the same without a word: when nobody else was left, the notice said "Nothing to tidy", although a summary was missing and the person had perhaps just put the plan right.

`docs/features.md` says nothing of tidying at all, although its button now stands in the sidebar.

## What Changes

- A press tries again what failed before, after everybody else. That goes for "Tidy now" and for "Run now" at the summaries.
- A run by the clock still leaves it alone for six hours, and then also asks about everybody else first.
- A run says why somebody has no summary, so a press does not answer "Nothing to tidy" then. It also says so at each later press while that is so.
- What one plan did not answer, or not in a way that is of use, holds for that plan only. Another one is asked about the same messages.
- `docs/features.md` says what tidying closes, and what "Tidy now" does.
- The spec of the button says that a phone below 380 pixels has no room for it while the page reconnects, as it is built.

How many plans are asked in one run and in a day stays as it is.

## Capabilities

### New Capabilities

### Modified Capabilities

- `background-tidying`: what a run does about a summary that failed, and what it says when one is missing.

## Impact

Edited files:

- `server/src/comms/summaries.ts`, `server/src/services/automation.ts`: a run knows whether a person pressed for it, and says whom it left out and why.
- `server/src/__tests__/comms-summaries.test.ts`: the tests.
- `docs/features.md`, `openspec/changes/tidy-now-in-the-sidebar/specs/background-tidying/spec.md`: the words.
