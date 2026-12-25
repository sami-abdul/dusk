## ADDED Requirements

### Requirement: Default-Action Asks Without Closing Lines
When an agent ends a message without closing lines and states that it will perform an action unless the person objects or says otherwise (`object`, `stop me`, `tell me not to`, `veto`, `say otherwise`, `hear otherwise`, `hear nothing`, `nobody objects`) in either clause order, `readPlainAsk` SHALL detect an open ask (not an offer) and extract the agent's planned action as the item's concrete `defaultAction`.

The resulting card SHALL classify that default with `classifyDefaultAction` so the button is `"Approve default"`, requiring a second press whenever the action deletes, rotates or revokes keys, spends money, goes live, or reaches a person, while keeping own words and `"Not now"` available and offering no `"Done"` button. Conditional non-asks where the agent is not committing to act by itself (`"The deploy fails unless you set the token."`, `"It retries by itself unless you turn that off."`, `"I won't touch it unless you ask."`) SHALL produce no ask.

Relative forward durations in the ask (`"within 2 hours"`, `"in 30 minutes"`, and similar minute/hour/day offsets) SHALL be resolved against the timestamp when the message finished (`finishedAt`), stored as a concrete deadline on the item and card, and alert under the same rules as every other time-bound ask.

#### Scenario: Objection window before the action
- **WHEN** an agent finishes a message at 10:00 saying "I found 14 log files older than 30 days. Unless you object within 2 hours, I will archive them to cold storage and delete the local copies automatically."
- **THEN** Dusk creates an open card with `hasDefault: true`, `defaultAction` naming the archive-and-delete step, `reversible: false` (requiring a second press on `"Approve default"`), `deadlineAt` at 12:00 (2 hours after `finishedAt`), and alerts as a time-bound ask

#### Scenario: Action before the objection clause
- **WHEN** an agent finishes a message at 10:00 saying "I will rotate the staging API keys in 30 minutes unless you object first."
- **THEN** Dusk creates an open card with `hasDefault: true`, `defaultAction` naming the key rotation, `reversible: false` (requiring a second press on `"Approve default"`), and `deadlineAt` at 10:30 (30 minutes after `finishedAt`)

#### Scenario: Conditional statements that are not asks
- **WHEN** an agent finishes a message with "The deploy fails unless you set the token.", "It retries by itself unless you turn that off.", or "I won't touch it unless you ask."
- **THEN** `readPlainAsk` returns `null` and Dusk creates no card

### Requirement: Several Questions in One Plain Paragraph
When an agent asks several questions in a single paragraph without closing lines, whether numbered inline (`1. ...? 2. ...?`) or unnumbered (`Should ...? Which ...?`), and whether or not preceded by a colon lead-in such as `"Before I finish the backup job, I need two answers:"` or `"I need two answers:"`, `readPlainAsk` and `readPlainQuestion` SHALL keep every question as its own `NeedsOperatorItem` with its item number, its choices, and its own answer slot, so the Inbox list reports the full count of questions.

#### Scenario: Numbered questions in one paragraph
- **WHEN** an agent writes "Before I finish the backup job, I need two answers: 1. Should backups run at 02:00 or 04:00? 2. How many daily copies should I keep, 7 or 14?"
- **THEN** the card contains two `NeedsOperatorItem` entries (`itemNumber` 1 and 2) covering both questions, and the Inbox list reports 2 questions

#### Scenario: Unnumbered questions in one paragraph
- **WHEN** an agent writes "I need two answers: Should the export include archived rows? Which currency should the totals use?"
- **THEN** the card contains two `NeedsOperatorItem` entries (`itemNumber` 1 and 2) covering both questions, and the Inbox list reports 2 questions
