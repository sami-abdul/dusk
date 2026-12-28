## Why
Scheduled checks can push the line that settled a question out of view. An unrelated request in a later message can keep the earlier card open.

## What Changes
Give the reply and the agent's evidence room. Check the evidence separately for protected decisions. Fold settled rows and check new requests before closing the earlier card.

## Capabilities
### Modified Capabilities
- `ask-stands-alone` covers the evidence that settles each row.

## Impact
The server reads the thread in pages. The plan may get one extra question per reading within the existing hourly budget.
