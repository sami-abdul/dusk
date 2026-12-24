## ADDED Requirements

### Requirement: A Lane Only Where Agents Know One
The reply field SHALL offer a lane only while the folder that `wattsonDir` names exists on the computer Dusk runs on. Where it does not exist, the page SHALL NOT show the word in the reply field, and no message SHALL carry a lane to an agent, whatever the page sent and whatever a person chose before. A missing folder SHALL raise no alert and no error. A card of another, linked computer SHALL follow the computer Dusk runs on, because T3 does not say what is installed there. The `capabilities` of `GET /api/health` SHALL say with the boolean `lanes` whether the folder exists. Where the folder exists, the button, its two choices and what they send SHALL stay as they are.

#### Scenario: Computer without the kit
- **WHEN** a person opens a card whose thread has a plan and a model, and the folder does not exist
- **THEN** the reply field shows the plan and the model, and nothing about a lane

#### Scenario: Computer with the kit
- **WHEN** the folder exists and a person picks "max lane" and sends "Go ahead"
- **THEN** the agent gets "max lane", an empty line and "Go ahead"

#### Scenario: A lane from an older page
- **WHEN** the folder does not exist and a page sends a reply or a decision with a lane
- **THEN** the agent gets the text without the lane

#### Scenario: A lane chosen before the kit went
- **WHEN** a person chose "max lane" for an answer, the folder goes, and the person sends "Go ahead"
- **THEN** the page shows and sends "Go ahead" alone

#### Scenario: Kit installed while Dusk runs
- **WHEN** the folder appears while Dusk runs
- **THEN** the button is there after the next sync, without a restart
