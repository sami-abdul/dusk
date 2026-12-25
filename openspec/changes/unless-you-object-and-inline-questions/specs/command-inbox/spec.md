## ADDED Requirements

### Requirement: Time to object without approval
When the rules recognise that an agent will act unless the person objects, Dusk SHALL show the sentence as a title and the message in the conversation. The item SHALL have no proposed action, no default and no attached paragraph context. The line under the title SHALL say “The agent goes ahead by itself unless you object.”

The person SHALL be able to answer in their own words, choose Not now or close the card without telling the agent. Dusk SHALL never agree on the person's behalf. The item SHALL offer no approval, Go ahead or Done shortcut. Approving all defaults SHALL skip it. A plan reading SHALL keep its usual answers and checks.

Dusk SHALL count relative times from the end of the message and alert on the day the person is needed. A later DONE report after the deadline can settle the ask.

#### Scenario: Objection before the action
- **WHEN** an agent finishes “Unless you object within 2 hours, I will archive the logs.” at 10:00
- **THEN** Dusk shows an ask due at 12:00 with no default, and a press cannot approve it

#### Scenario: Action before the objection
- **WHEN** an agent finishes “I will rotate the staging API keys in 30 minutes unless you object first.” at 10:00
- **THEN** Dusk shows an ask due at 10:30 with no default, even if the title needs shortening

#### Scenario: An agent that waits for instructions
- **WHEN** the agent says “I won't touch it unless you ask.” or “The deploy fails unless you set the token.”
- **THEN** the rules create no objection window

### Requirement: Several Questions in One Plain Paragraph
When an agent asks several questions in a single paragraph without closing lines, whether numbered inline (`1. ...? 2. ...?`) or unnumbered (`Should ...? Which ...?`), and whether or not preceded by a colon lead-in such as `"Before I finish the backup job, I need two answers:"` or `"I need two answers:"`, `readPlainAsk` and `readPlainQuestion` SHALL keep every question as its own `NeedsOperatorItem` with its item number, its choices, and its own answer slot, so the Inbox list reports the full count of questions.

#### Scenario: Numbered questions in one paragraph
- **WHEN** an agent writes "Before I finish the backup job, I need two answers: 1. Should backups run at 02:00 or 04:00? 2. How many daily copies should I keep, 7 or 14?"
- **THEN** the card contains two `NeedsOperatorItem` entries (`itemNumber` 1 and 2) covering both questions, and the Inbox list reports 2 questions

#### Scenario: Unnumbered questions in one paragraph
- **WHEN** an agent writes "I need two answers: Should the export include archived rows? Which currency should the totals use?"
- **THEN** the card contains two `NeedsOperatorItem` entries (`itemNumber` 1 and 2) covering both questions, and the Inbox list reports 2 questions
