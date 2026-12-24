## ADDED Requirements

### Requirement: Setup Opens in a Page That Was Open Before
When Dusk was started over while a page shows it, that page SHALL open setup by itself once Dusk answers again, as it does after a reload. When a Dusk that is set up only starts again, the page SHALL stay where it was. Setup that the person closed in a page SHALL stay closed there.

#### Scenario: Dusk is started over
- **WHEN** a page shows an Inbox that is set up, and the person starts Dusk over
- **THEN** the page opens the first screen of setup without a reload, and never says that the person is caught up

#### Scenario: Dusk only starts again
- **WHEN** Dusk is updated or starts again while a page is open
- **THEN** no setup opens
