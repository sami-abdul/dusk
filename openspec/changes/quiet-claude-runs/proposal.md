## Why

A tidying question can contain messages from other people. Claude Code can send Anthropic usage figures and error reports during the run. Dusk needs neither to tidy the inbox.

## What Changes

Turn off usage and error reporting to Anthropic for each Claude Code process that Dusk starts for tidying. Leave the person's own Claude Code settings alone.

## Capabilities

### Modified Capabilities

- `background-tidying` turns off reporting to Anthropic during Claude Code runs.

## Impact

- `server/src/services/automation-llm.ts` sets the two variables.
- `server/src/__tests__/tidying-answers-only.test.ts` and `server/src/__tests__/t3-own-plans.test.ts` check what the process receives.
- `docs/settings.md` explains which runs this affects.
