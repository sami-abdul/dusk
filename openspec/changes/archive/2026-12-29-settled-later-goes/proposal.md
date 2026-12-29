## Why
Scheduled checks can push the line that settled a question out of view. When that line also asks for something new, closing the earlier card can hide the new request.

## What Changes
Give the reply and the agent's evidence room. Check the evidence separately for protected decisions. Give a new request its own card before closing the earlier one.

## Capabilities
### Modified Capabilities
- `ask-stands-alone` covers the evidence that settles each row.

## Impact
The server reads the thread in pages. The plan may get one extra question per reading within the existing hourly budget.
