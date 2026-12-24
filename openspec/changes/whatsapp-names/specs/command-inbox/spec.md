## ADDED Requirements

### Requirement: Mentions In The Logs Of The WhatsApp Bridge
A log of the WhatsApp bridge has WhatsApp's own numbers for the people in a mention, and does not say whose they are. In what is read from it, a linked ID in a mention or in the place of a sender SHALL show as "Group member" with its last four digits. A note of WhatsApp's own in the place of a sender SHALL show as "Group member" with four digits that tell it from another note. The ID and the key of a message SHALL stay those of the text in the log. A message that speaks to somebody whom the user mentions in that log SHALL count as one to somebody else.

#### Scenario: A mention in a log
- **WHEN** a log has the line "Dana Reyes: @123450000000001 can you print them?"
- **THEN** it shows as "@Group member 0001 can you print them?" and a conversation that was archived stays so

#### Scenario: Somebody the user knows
- **WHEN** the user wrote "@123450000000001 thanks" earlier in that log, and its newest message is "@123450000000001 can you print them?"
- **THEN** the conversation does not wait on the user
