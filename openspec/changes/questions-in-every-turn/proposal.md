## Why

After a person answers a T3 form, the agent can ask a follow-up question in the same turn. The inbox misses that question when another agent started the turn.

## What Changes

- Show plain questions in the person's threads whoever starts the turn.
- In a thread that an agent or schedule opened, count only questions after the person first writes, answers a form or gives feedback with an approval.
- After an update, bring in the last three days of questions that the old rule skipped, without alerts.

## Capabilities

### Modified Capabilities

- `plain-questions` covers questions after form answers and reports from other agents.

## Impact

The server already knows which threads belong to the person. Store the first start with this rule alongside the earlier dates. The database schema, API and plan's search stay the same.
