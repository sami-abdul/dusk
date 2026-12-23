## ADDED Requirements

### Requirement: Alerts Are Changed In Settings
Settings SHALL show and change when Dusk may alert the person: which kinds of card alert, and quiet hours with their start, end and on or off. A change SHALL count for the next alert without a restart, SHALL survive one, and SHALL show in every open window. It SHALL also work when setup was skipped. Changing one choice SHALL leave the others as they are. When a change cannot be saved, the row it was made in SHALL say so and why, with a button that tries again and saves everything in that row that was not saved.

#### Scenario: Quiet hours changed after setup
- **WHEN** a person sets quiet hours to 23:15 until 06:45 in Settings
- **THEN** a card that is not urgent sends no alert at 23:20 and one at 06:50
- **AND** Settings shows 23:15 and 06:45, also after a restart

#### Scenario: Setup was skipped
- **WHEN** a person skipped setup and turns off alerts for failed runs in Settings
- **THEN** a failed run sends no alert and a question still does
- **AND** quiet hours that nobody chose keep their times and their zone, and setup opened later still takes the zone of its browser

#### Scenario: A kind turned off
- **WHEN** a person turns off "Questions, approvals and sign-ins"
- **THEN** no question, approval, draft or sign-in alerts any browser

#### Scenario: A kind turned on again
- **WHEN** a person turns alerts for failed runs on after two runs failed while they were off
- **THEN** those two send no alert and the next failed run does

#### Scenario: A kind turned off and on during the quiet hours
- **WHEN** a question waits for the end of the quiet hours, and the person turns questions off and on again
- **THEN** that question alerts when the quiet hours end
- **AND** one asked while questions were off does not, also when its card shows up only after they are on again

#### Scenario: Dusk does not answer
- **WHEN** a person changes both quiet hour times and turns off alerts for failed runs while Dusk does not answer
- **THEN** both rows show what is saved, and say that the change was not saved
- **AND** once Dusk is back, "Try again" in the row of the quiet hours saves both times
- **AND** a time that the person set in another window meanwhile stays

### Requirement: Quiet Hours Follow The Clock Of Whoever Set Them
Quiet hours SHALL be kept with the time zone, by name, of the browser they were changed in, and every change of them in Settings SHALL save it. They SHALL start and end at the minute the person saved, on the clock of that zone, also after that clock changes for summer time. Hours that no person has set SHALL follow the server's own zone. Hours in a settings file, and hours an earlier version saved without a zone, SHALL keep the Pakistan times they had. Equal start and end times SHALL mean no quiet hours, and Settings SHALL say so.

#### Scenario: Half past
- **WHEN** quiet hours are 22:30 until 07:15
- **THEN** a card alerts at 22:29 and at 07:15, and not at 22:30 or 07:14

#### Scenario: A person far from the server
- **WHEN** a person in New York or in Kolkata sets quiet hours of 22:00 until 07:00 in their browser, on a server that runs elsewhere
- **THEN** alerts stay silent from 22:00 until 07:00 on that person's own clock

#### Scenario: The night the clocks change
- **WHEN** the clock in New York goes forward or back during the night
- **THEN** the quiet hours still end at 07:00 on that clock

#### Scenario: Another zone
- **WHEN** a person in London opens Settings and the quiet hours were saved in Berlin
- **THEN** Settings says the times are Berlin times, and one press makes them London times
- **AND** it says so too where both clocks show the same time only for a part of the year

### Requirement: Every Ask Alerts
An ask SHALL alert because a person has to answer it, whatever words are in it and whatever kind of card it became, on this computer and on a linked one. The kinds the person turned off, quiet hours and the rule for cards of low priority SHALL still count. A card that only lists an issue or a pull request SHALL NOT alert. An ask that an earlier version left out and that already waited at the first start of this version SHALL NOT alert.

#### Scenario: Approval for a deploy
- **WHEN** an agent waits with "Approve the staging deploy", on this computer or on a linked one
- **THEN** the person's browsers get one alert

#### Scenario: Only listed
- **WHEN** a pull request or an issue from a connected tool appears in the inbox
- **THEN** no alert is sent for it

#### Scenario: Waiting since before the update
- **WHEN** three asks about pull requests wait while this version starts for the first time
- **THEN** none of them alerts, and the next one does

### Requirement: Alerts Are Turned On And Off Per Browser
Settings SHALL show whether this browser gets alerts, from the browser's own permission and from what the server knows, and one switch SHALL turn them on or off here only. When this browser cannot get alerts, Settings SHALL say why and what to do.

#### Scenario: Turned off
- **WHEN** a person turns alerts off in one browser
- **THEN** that browser gets no further alert and the person's other browsers still do
- **AND** it stays off on the next visit, also when the browser could not drop its sign-up, and another window of it says that alerts are off

#### Scenario: Cards that wait already
- **WHEN** a person turns alerts on in a browser while twenty cards wait
- **THEN** none of the twenty alerts that browser, and the next card does
- **AND** a linked computer that waits for a new sign-in alerts it all the same, because nothing comes from there until then

#### Scenario: An iPhone signed up before the update
- **WHEN** this version starts for the first time, and an iPhone signed up with an earlier one, whose alerts Apple refused
- **THEN** none of the cards that wait alerts that iPhone, and the next one does

#### Scenario: Blocked by the browser
- **WHEN** the browser blocks notifications for this address
- **THEN** Settings shows alerts as off, and says to allow them in the browser's own settings

#### Scenario: Signed up with an earlier Dusk
- **WHEN** the browser still holds a sign-up made with another Dusk's key at this address
- **THEN** Settings says that alerts stopped coming to this browser, and turning them on replaces the sign-up and alerts arrive

#### Scenario: The server did not say
- **WHEN** the server gives no answer to whether this browser gets alerts
- **THEN** Settings says that it could not check, with a button to check again

### Requirement: An Alert That Is Refused Is Reported
Alerts SHALL name a contact address on a real domain, because Apple refuses others. When a push service refuses a test, Settings SHALL say that it did not get through and which service gave which reason. A refusal of a real alert SHALL be written to the server's log once per reason.

#### Scenario: A test that is refused
- **WHEN** Apple answers a test with 403 and a reason
- **THEN** Settings says that the test did not get through, that Apple refused it, and the reason

#### Scenario: A browser that is gone
- **WHEN** the push service answers that the browser's sign-up no longer exists
- **THEN** the server forgets it, and Settings shows alerts as off in that browser
