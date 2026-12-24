## ADDED Requirements

### Requirement: The Last Screen Turns Alerts On
The last screen of setup SHALL say whether this browser gets alerts, and SHALL turn them on with one press, as Settings does. Until a browser of the person's gets alerts, nothing on the screen SHALL read as if alerts were on: it SHALL say that the kinds of alert and the quiet hours count once alerts are on. Where this browser cannot get alerts, the screen SHALL say why and what to do in place of the button. Setup SHALL finish with alerts off when the person does not turn them on.

#### Scenario: Nothing pressed
- **WHEN** a person reaches the last screen in a browser that never asked them about notifications
- **THEN** the screen says that alerts are off in this browser, beside a button that turns them on
- **AND** when they finish setup without that button, Settings says the same

#### Scenario: One press
- **WHEN** the person presses the button and allows notifications in the browser's own question
- **THEN** the screen says that alerts are on in this browser, and a test alert comes by itself
- **AND** the kinds of alert and the quiet hours no longer wait for alerts to be turned on

#### Scenario: A phone has alerts already
- **WHEN** another browser of the person's gets alerts and this one does not
- **THEN** the kinds of alert and the quiet hours are shown as in force, and the screen still says that alerts are off in this browser

#### Scenario: The browser cannot
- **WHEN** setup is open in a private window that refuses, over plain http, or in Safari on an iPhone
- **THEN** the screen says what stands in the way and what to do, and offers no button that cannot work

#### Scenario: Escape while the browser asks
- **WHEN** the person presses Escape while the browser's question is open
- **THEN** setup stays open with every choice

#### Scenario: Replay
- **WHEN** a person replays setup from Settings
- **THEN** the last screen says whether alerts are on in this browser and that Settings turns them on, and changes nothing
