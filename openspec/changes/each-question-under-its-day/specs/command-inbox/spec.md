## MODIFIED Requirements

### Requirement: Open Asks Grouped By When The Person Is Needed
Needs you SHALL group what is open by when the person is needed in the viewer's own clock and time zone, in order from top to bottom: `Overdue`, `Today`, `Tomorrow`, one heading per later day within the next two weeks (`Tue 29 Dec`), one heading per month from the third week onward (`January`, with year when needed to avoid ambiguity), and `No date` last. A card SHALL have one row under each heading that its open questions stand under, as "A Row Has The Questions Of One Day" says. Each heading SHALL display how many rows it has, and empty headings SHALL NOT be rendered. Within each heading, rows SHALL sort by time of day first (timed rows before date-only rows on the same day, and dated rows before undated rows in `Today`), then by priority, then oldest ask first.

#### Scenario: Time zone changes the local clock and can change the day
- **WHEN** an open ask is needed at `10:00` in `Asia/Karachi` and viewed in `Europe/Istanbul`
- **THEN** its clock time renders as `08:00` in the viewer's zone
- **AND** an ask at `01:00` in `Asia/Karachi` viewed in `Europe/Istanbul` falls under the previous calendar day (`23:00`)

#### Scenario: Two weeks ahead groups by day, and the third week onward groups by month
- **WHEN** open asks fall on today, tomorrow, five days from now, and twenty days from now
- **THEN** they appear under `Today`, `Tomorrow`, the formatted weekday-and-date heading (such as `Tue 29 Dec`), and the month heading (such as `January`)

#### Scenario: Undated work that holds something up stands under Today, while non-blocking undated work stands under No date
- **WHEN** undated open cards include a stopped agent waiting for an answer, a stopped agent that asks for a review or a merge, a failed run, a broken connector alert, a pull request review that no thread asks for, and an offer card
- **THEN** both stopped agents, the failed run, and the broken connector alert appear under `Today`
- **AND** the pull request review and offer card appear under `No date`, and so does a review that an agent asks for while it goes on with its work

#### Scenario: A multi-item card follows its earliest unanswered item
- **WHEN** a card has two open questions, one needed tomorrow and one needed next Tuesday
- **THEN** it has a row under `Tomorrow` with the first question and a row under `Tue 29 Dec` with the second, and each heading counts one
- **AND** once the first is answered its row goes, and the row under `Tue 29 Dec` stays where it is

#### Scenario: An open item without a day keeps its card under Today
- **WHEN** a card has three open questions and only one of them has a day, next Tuesday, because the person moved it there or the agent named it
- **THEN** a row with the other two stands under `Today` without a day, and a row with that one under `Tue 29 Dec`
- **AND** Needs you counts the card once
- **AND** an overdue question has a row under `Overdue`, and a question that only offers more work has one under `No date`

#### Scenario: Two questions for one day
- **WHEN** a card has two open questions for tomorrow, one of them at 10:00
- **THEN** it has one row under `Tomorrow`, which stands by the earlier of the two and says "2 questions"

#### Scenario: A failed run that goes on by itself waits for nobody
- **WHEN** a run stopped at a usage limit and T3 has its agent go on once the limit is over
- **THEN** its card stands under `No date`, and under `Today` when the agent did not go on

#### Scenario: A day without a clock time never shows a fabricated clock
- **WHEN** an item has `needed.at === null` or a date-only deadline without a clock time
- **THEN** its chip and summary show only the day and never display `00:00` or `18:00`
- **AND** a date-only item due on today's calendar day stands under `Today`, not `Overdue`

#### Scenario: A "from" date ready now stands under Today, not Overdue
- **WHEN** an item has `needed.is === 'from'` whose day or moment has already arrived
- **THEN** it stands under `Today` rather than `Overdue`

### Requirement: An Ask For A Later Day Alerts On That Day
An open ask that stands under a later day in Needs you SHALL NOT alert before that day, also not when it comes. When the day has come it SHALL alert once: at the time from which on the person is needed, or at 09:00 on the person's clock when the ask names a day alone or a deadline. What has to be done before 10:00 of the person's day SHALL alert at 18:00 on the evening before, and at once when it comes after that. The same goes for a deadline that the quiet hours of the morning would leave less than an hour for. In the quiet hours an alert SHALL wait for their end, as every alert does. Asks whose alert comes at the same moment SHALL be one alert that names them, and it SHALL wait up to a minute for those that T3 has yet to be read again for. Where the quiet hours would hold the alert of that evening back too until less than an hour is left, the ask SHALL alert when it comes. A question for a later day SHALL alert on that day also when its card has alerted for something else, and that alert SHALL name this question. So SHALL every alert on a day of a card whose first open question is for another day.

#### Scenario: A day without a time
- **WHEN** an agent asks on Friday for something that it needs on Tuesday
- **THEN** nothing alerts on Friday, and one alert comes on Tuesday at 09:00 that says "Needed today"

#### Scenario: A time from which on the person is needed
- **WHEN** an ask is needed on Tuesday from 14:00 on
- **THEN** its alert comes on Tuesday at 14:00

#### Scenario: Something for now on the same card
- **WHEN** a card asks for one thing from 18:00 on and for another without a day
- **THEN** it alerts as it comes, and not again at 18:00 of the same day

#### Scenario: Something for a later day on the same card
- **WHEN** a card asks on Friday for one thing without a day and for another on Tuesday
- **THEN** it alerts on Friday as it comes, and once more on Tuesday at 09:00 with the question for Tuesday, unless that was answered or closed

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

## ADDED Requirements

### Requirement: A Row Has The Questions Of One Day
In the open tab of Needs you a card SHALL have one row for each heading that its open questions stand under. A question SHALL stand under its own day. Without a day it SHALL stand under `Today` while its agent waits for it, and under `No date` when nobody does. Questions under one heading SHALL be one row. A card without days, a card of due tasks, a review, an alert, a mail, a draft, a run that failed and a card that went to an agent SHALL have one row, and so SHALL every card under Later and Closed.

A row SHALL look like a card of its own. Its title SHALL be its question when it has one, and the title of the card when it has several. The number of questions, the time and the mark for a message that is on its way SHALL be those of the row. The number at Needs you, the headings and the tabs on a phone SHALL count rows, so a question for tomorrow adds nothing to today. The keys SHALL go from row to row, and after an answer the next row SHALL open, also when that belongs to the same card. A link to a card SHALL open the row that is needed first. A search and a filter SHALL show every row of a card that fits.

An open row SHALL show the conversation and its own questions. One quiet line below them SHALL say how many more questions the card has and for when, and SHALL lead to them. When a question gets another day, its row SHALL go there. The row that the person looks at SHALL stay open when questions of its card get or lose a day, and no row SHALL change places while a pointer, a finger or the keyboard is at work in the list.

#### Scenario: A row opens
- **WHEN** a card asks for one thing now and one for next Tuesday, and the person opens its row under `Today`
- **THEN** the card shows the first question alone, with "1 more question for Tue 29 Dec" below it
- **AND** a press on that line opens the row under `Tue 29 Dec`

#### Scenario: The next row is the same card
- **WHEN** the person answers the row under `Today`, and the row below it is the one for tomorrow of the same card
- **THEN** that row opens, with the question for tomorrow

#### Scenario: A reading that comes later
- **WHEN** a plan reads that the second of three questions is for Friday while the person looks at the row with all three
- **THEN** the row stays open with the other two, and a row for the second stands under Friday

#### Scenario: The person moves the open question
- **WHEN** the person says "Not now" until Tuesday to the only question of the open row
- **THEN** the row stays open, and stands under Tuesday once their hand has left the list

### Requirement: What Is Done On A Row Is For Its Questions
An answer on a row SHALL go out alone, and the other rows of the card SHALL stay as they are. Words typed under a row SHALL name a question of that row to the agent where they name one, and a plan SHALL read them for the questions of that row alone. A number in them SHALL count only when the row shows it, so on a row with one question a list "1. ... 2. ..." is plain words. Words on a row SHALL NOT close a card on which a question of another row is open. What the person has chosen, typed, attached or spoken on one row SHALL NOT show on another row of the card and SHALL NOT go out with it. It SHALL be there again after a reload, for files by their names, and typed words and choices SHALL be there in a second window. When rows join, their texts SHALL stand together in the row that is left. When the open row loses a question that its text or files were for, they SHALL stay and SHALL say that they were for something else until the question is back or the person changes them, and a press in that moment SHALL send nothing. When a plan has cut the questions another way since the page showed them, what comes from a row SHALL be for the questions that it had, at their new places, and SHALL settle none of another row. The line above words from a row SHALL name a question of that row. A message that comes back into the reply box SHALL come back on the row that it was written on.

"Close" on a row SHALL close its questions, SHALL NOT tell the agent, SHALL NOT count as an answer to them anywhere, and SHALL have an Undo in its notice and with the key Z. On the last row of a card it SHALL close the card. "Not now" SHALL be for the question that it is pressed on. The group, the priority, Snooze, Hide and a tick in Select SHALL be for the whole card, and the notice of Snooze and Hide SHALL say when questions for other days went along.

#### Scenario: Words on one row, an answer on the other
- **WHEN** the person types "ask Dana first" on the row for Tuesday without sending it, and then approves the default on the row for today
- **THEN** the agent gets the approval alone, and the words still stand on the row for Tuesday, also after a reload

#### Scenario: Words under the second question
- **WHEN** a card asks two things for two days, and the person types "blue" under the second one and sends it
- **THEN** the message names the second question to the agent, and the first one stays open

#### Scenario: More words on a row that is dealt with
- **WHEN** the row for Tuesday has its answer, and the person sends "use the matte paper" from it while the question for today is open
- **THEN** the agent gets the words, and the card stays open with the row for today

#### Scenario: A list on a row with one question
- **WHEN** the person types "1. Monday 2. no" under the third question of a card, which stands alone in its row
- **THEN** the first and the second question stay open

#### Scenario: Closed by row
- **WHEN** the person closes the row for today of a card that also asks something for Tuesday
- **THEN** the row for today goes, the row for Tuesday stays, and the agent gets nothing
- **AND** Undo brings the row for today back

#### Scenario: The card changed meanwhile
- **WHEN** the person closes a row, and one of its questions was answered in another window before that
- **THEN** nothing is closed, and the page shows the card as it is now

#### Scenario: Hidden with all it asks
- **WHEN** the person hides that card from its row for today
- **THEN** both rows go, and the notice says that one question for another day went along
