## ADDED Requirements

### Requirement: Alerts Are Changed In Settings
Settings SHALL show and change when Dusk may alert the person: which kinds of card alert, and quiet hours with their start, end and on or off. A change SHALL count for the next alert without a restart, SHALL survive one, and SHALL show in every open window. It SHALL also work when setup was skipped. Changing one choice SHALL leave the others as they are.

#### Scenario: Quiet hours changed after setup
- **WHEN** a person sets quiet hours to 23:15 until 06:45 in Settings
- **THEN** a card that is not urgent sends no alert at 23:20 and one at 06:50
- **AND** Settings shows 23:15 and 06:45, also after a restart

#### Scenario: Setup was skipped
- **WHEN** a person skipped setup and turns off alerts for failed runs in Settings
- **THEN** a failed run sends no alert and a question still does

#### Scenario: A kind turned off
- **WHEN** a person turns off "Questions, approvals and sign-ins"
- **THEN** no question, approval, draft or sign-in alerts any browser

#### Scenario: A kind turned on again
- **WHEN** a person turns alerts for failed runs on after two runs failed while they were off
- **THEN** those two send no alert and the next failed run does

### Requirement: Quiet Hours Keep Their Minutes
Quiet hours SHALL start and end at the minute the person saved, on the clock of the zone they were saved in, also after that clock changes for summer time. Equal start and end times SHALL mean no quiet hours, and Settings SHALL say so.

#### Scenario: Half past
- **WHEN** quiet hours are 22:30 until 07:15
- **THEN** a card alerts at 22:29 and at 07:15, and not at 22:30 or 07:14

#### Scenario: Another zone
- **WHEN** a person in London opens Settings and the quiet hours were saved in Berlin
- **THEN** Settings says the times are Berlin times

### Requirement: Alerts Are Turned On And Off Per Browser
Settings SHALL show whether this browser gets alerts, from the browser's own permission and from what the server knows, and one switch SHALL turn them on or off here only. When this browser cannot get alerts, Settings SHALL say why and what to do.

#### Scenario: Turned off
- **WHEN** a person turns alerts off in one browser
- **THEN** that browser gets no further alert and the person's other browsers still do

#### Scenario: Cards that wait already
- **WHEN** a person turns alerts on in a browser while twenty cards wait
- **THEN** none of the twenty alerts that browser, and the next card does

#### Scenario: Blocked by the browser
- **WHEN** the browser blocks notifications for this address
- **THEN** Settings shows alerts as off, and says to allow them in the browser's own settings

#### Scenario: Signed up with an earlier Dusk
- **WHEN** the browser still holds a sign-up made with another Dusk's key at this address
- **THEN** turning alerts on replaces it and alerts arrive

### Requirement: An Alert That Is Refused Is Reported
Alerts SHALL name a contact address on a real domain, because Apple refuses others. When a push service refuses a test, Settings SHALL say that it did not get through and which service gave which reason. A refusal of a real alert SHALL be written to the server's log once per reason.

#### Scenario: A test that is refused
- **WHEN** Apple answers a test with 403 and a reason
- **THEN** Settings says that the test did not get through, that Apple refused it, and the reason

#### Scenario: A browser that is gone
- **WHEN** the push service answers that the browser's sign-up no longer exists
- **THEN** the server forgets it, and Settings shows alerts as off in that browser
