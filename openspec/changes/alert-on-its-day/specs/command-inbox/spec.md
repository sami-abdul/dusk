## ADDED Requirements

### Requirement: An Ask For A Later Day Alerts On That Day
An open ask that stands under a later day in Needs you SHALL NOT alert before that day, also not when it comes. When the day has come it SHALL alert once: at the time from which on the person is needed, or at 09:00 on the person's clock when the ask names a day alone or a deadline. For a deadline before 10:00 the alert SHALL come one hour before it. In the quiet hours it SHALL wait for their end, as every alert does. Asks whose alert comes at the same moment SHALL be one alert that names them, and it SHALL wait up to a minute for those that T3 has yet to be read again for. Where the quiet hours would hold the alert back until less than an hour is left to a deadline, the ask SHALL alert when it comes.

#### Scenario: A day without a time
- **WHEN** an agent asks on Friday for something that it needs on Tuesday
- **THEN** nothing alerts on Friday, and one alert comes on Tuesday at 09:00 that says "Needed today"

#### Scenario: A time from which on the person is needed
- **WHEN** an ask is needed on Tuesday from 14:00 on
- **THEN** its alert comes on Tuesday at 14:00

#### Scenario: Moved by the person
- **WHEN** a person moves an ask that alerted when it came to Tuesday, and on Monday to Thursday
- **THEN** nothing alerts on Tuesday, and one alert comes on Thursday

#### Scenario: Moved to today by the person
- **WHEN** the person moves an ask to the day that it is, and that day alerted already or the hour of its alert is over
- **THEN** nothing alerts, because they know of it, and a later question on the same card alerts as it comes

#### Scenario: Dealt with before its day
- **WHEN** an ask for Tuesday is answered or dismissed on Monday
- **THEN** nothing alerts on Tuesday

#### Scenario: Several for one morning
- **WHEN** three asks are for Tuesday without a time
- **THEN** one alert comes at 09:00 that says how many they are and names them

#### Scenario: The server was off
- **WHEN** the computer with the server is off on Tuesday at 09:00 and starts at 11:00
- **THEN** the alert comes then, once, also when the server starts again after it

#### Scenario: Answered elsewhere while the server was off
- **WHEN** the server starts after 09:00 and a linked machine has yet to say how its asks stand
- **THEN** the alert waits for it, a minute at most, and names nothing that was answered there meanwhile

#### Scenario: A deadline right after the quiet hours
- **WHEN** an agent asks in the afternoon for an answer until 08:00 of the next day, and the quiet hours end at 08:00
- **THEN** the ask alerts when it comes

#### Scenario: The first start with this version
- **WHEN** a person updates while asks stand under Overdue and Today that alerted before
- **THEN** none of them alerts again
