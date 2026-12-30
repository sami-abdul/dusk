## Why

After another agent sends a report, the history reader or duplicate cleanup can close an unanswered question. A repeat also creates another card and alert.

## What Changes

Protect the original question during both checks. Reuse the waiting card when a report repeats the question.

## Capabilities

### Modified Capabilities

- `plain-questions` covers how two questions in a thread coexist and when a repeat adds a card.

## Impact

The linked reader, local T3 history reader and card cleanup share the distinction introduced in `questions-in-every-turn`. No change to T3 or the database schema.
