## ADDED Requirements

### Requirement: Time to object without approval

Dusk SHALL read the ordinary question first. If it finds one, its wording, certainty and closing rules SHALL stand even if the message also mentions an objection. Only when it finds nothing or an offer SHALL it look for an invitation to object.

When no other ask waits in the thread and the rules recognise that an agent will act unless the person objects, Dusk SHALL show one ask for the person. The card SHALL say “The agent goes ahead by itself unless you object.” It SHALL allow written answers, Not now and closing without telling the agent. It SHALL offer no approval, Done or default. Bulk approval SHALL skip it. A plan reading SHALL keep its usual choices and checks.

Dusk SHALL count relative times from message completion and alert for the earliest deadline. An objection SHALL close under the same rules as an ordinary plain ask.

#### Scenario: A question still waits
- **WHEN** an agent asks which region to use for a backup and later says it will archive logs unless the person objects
- **THEN** the backup question stays open unchanged and receives the reply

#### Scenario: A partial history arrives first
- **WHEN** a linked machine sends only an invitation to object and then sends an earlier unanswered question
- **THEN** the question takes the card and keeps it through further reads in either order

#### Scenario: Objection before the action
- **WHEN** the agent finishes “Unless you object within 2 hours, I will archive the logs.” at 10:00
- **THEN** the card is due at 12:00 and offers no approval

#### Scenario: Action before the objection
- **WHEN** the agent finishes “I will release the patch in 30 minutes unless you stop me.” at 10:00
- **THEN** one reply box covers the message, due at 10:30, and the conversation shows the full message

#### Scenario: A question and an invitation in one sentence
- **WHEN** the agent says “I will archive the logs unless you object, but which region do you prefer for the backup?”
- **THEN** the region question keeps its place, certainty and closing rules

### Requirement: Several questions in one plain ask

The rules SHALL keep adjacent questions in one title and one reply box. When the item has several questions it SHALL require the person's own words. Dusk SHALL generate no numbered replies for these questions.

#### Scenario: A first question with a lead-in
- **WHEN** the agent writes “I need two answers: Should the export include archived rows? Which currency should the totals use?”
- **THEN** both questions appear in one title with no approval or Done shortcut
