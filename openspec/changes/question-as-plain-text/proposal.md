## Why

Tidying sends the text of waiting messages to the plan the person picked, through that plan's own program. A program should pass the text on and add nothing to it. Programs differ in how they read a text, though, and each of them may change with its next version. Dusk should not depend on that.

## What Changes

- A question goes to the program in a form that every program passes on word for word, and that says the same to the model. This holds for every program and version.
- Claude Code starts without the person's `CLAUDE.md`, which has nothing to do with tidying.
- The plan is told how to read the marks, such as the dollar sign of an amount, and an answer shows them as the messages had them.
- One function starts the program of a plan, and a test fails when another place does.

Codex goes on adding the person's `AGENTS.md` and the names of their skills, as it does in every thread.

## Capabilities

### New Capabilities

### Modified Capabilities
- `background-tidying`: a question reaches the plan as plain text, whatever a message says.

## Impact

- `server/src/services/automation-llm.ts`: the one place where a question goes to a program.
- `server/src/__tests__/tidying-answers-only.test.ts`.
