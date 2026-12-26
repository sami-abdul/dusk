## ADDED Requirements

### Requirement: An Ask For A Later Day Alerts On That Day
An open ask that stands under a later day in Needs you SHALL NOT alert before that day, also not when it comes. When the day has come it SHALL alert once: at the time from which on the person is needed, or at 09:00 on the person's clock when the ask names a day alone or a deadline. What has to be done before 10:00 of the person's day SHALL alert at 18:00 on the evening before, and at once when it comes after that. The same goes for a deadline that the quiet hours of the morning would leave less than an hour for. In the quiet hours an alert SHALL wait for their end, as every alert does. Asks whose alert comes at the same moment SHALL be one alert that names them, and it SHALL wait up to a minute for those that T3 has yet to be read again for. Where the quiet hours would hold the alert of that evening back too until less than an hour is left, the ask SHALL alert when it comes.

#### Scenario: A day without a time
- **WHEN** an agent asks on Friday for something that it needs on Tuesday
- **THEN** nothing alerts on Friday, and one alert comes on Tuesday at 09:00 that says "Needed today"

#### Scenario: A time from which on the person is needed
- **WHEN** an ask is needed on Tuesday from 14:00 on
- **THEN** its alert comes on Tuesday at 14:00

#### Scenario: Something for now on the same card
- **WHEN** a card asks for one thing from 18:00 on and for another without a day
- **THEN** it alerts as it comes, and not again at 18:00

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

#### Scenario: It came while the server was off
- **WHEN** an ask for Tuesday came on Sunday while the server was off, and the server starts on Tuesday at 00:30
- **THEN** nothing alerts in that night, and its alert comes at 09:00

#### Scenario: Answered elsewhere while the server was off
- **WHEN** the server starts after 09:00 and a linked machine has yet to say how its asks stand
- **THEN** the alert waits for it, a minute at most, and names nothing that was answered there meanwhile

#### Scenario: An early deadline in another zone than the person's
- **WHEN** an agent in Karachi asks on Friday for something before 09:05 on Tuesday, and the person is in Istanbul, where that is 07:05
- **THEN** one alert comes on Monday at 18:00 in Istanbul that says "Needed tomorrow by 07:05", and none on Tuesday

#### Scenario: Asked after that evening hour
- **WHEN** the same ask comes on Monday at 18:01
- **THEN** it alerts at once

#### Scenario: The first start with this version
- **WHEN** a person updates while asks stand under Overdue and Today that alerted before, one of them moved by the person to a day that was over by then
- **THEN** none of them alerts again
