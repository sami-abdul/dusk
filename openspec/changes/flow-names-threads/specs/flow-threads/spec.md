## Purpose

Let a person include threads opened on their behalf by naming them in Flow.

## ADDED Requirements

### Requirement: The list names the person's local threads
Every thread ID in a valid Flow list's `threads` SHALL count as the person's from its first message for questions, closing lines, forms and drafts on this computer. Both readers SHALL keep the usual exclusions. Other fields and other machines SHALL grant no ownership.

#### Scenario: The list arrives after a question
- **WHEN** a list names a local thread where an agent already asked a question
- **THEN** both readers recognise the question without reconnecting and the person sees one card

#### Scenario: The list changes or goes away
- **WHEN** a later reading names other threads, fails, or finds no file
- **THEN** the earlier threads still count, including after restart

#### Scenario: No list
- **WHEN** the person has never provided a list
- **THEN** the inbox uses the existing rules and makes no extra request to T3

### Requirement: Earlier questions arrive quietly
The first successful list SHALL keep quiet only alerts it introduces for earlier questions, including reminders already due. Later questions and questions in newly named threads on subsequent lists SHALL follow the usual alert rules.

#### Scenario: A second thread
- **WHEN** the next list adds a thread with a waiting question
- **THEN** only the new question alerts, once

#### Scenario: A question already belongs to the person
- **WHEN** the first list names its thread before quiet hours end
- **THEN** the waiting alert still goes out as usual, including for forms and approvals

#### Scenario: A newly discovered question is for a later day
- **WHEN** the first list shows a question with a reminder still to come
- **THEN** it alerts on its day
