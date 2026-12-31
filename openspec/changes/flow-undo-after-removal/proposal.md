## Why

If a question leaves Flow during the five seconds for Undo, Closed can still show the answer after the person takes it back.

## What Changes

When Undo succeeds for a missing question, clear the answer and keep the card out of Closed.

## Capabilities

### Modified Capabilities

- `flow-questions` follows Undo even when the list has dropped the question.

## Impact

Only the server changes. The page and saved data keep the same format.
