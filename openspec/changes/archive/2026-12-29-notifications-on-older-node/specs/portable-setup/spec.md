## ADDED Requirements

### Requirement: The Oldest Node.js Can Do Everything
Everything Dusk does SHALL work with every Node.js that the README allows, the oldest one too. No statement to its database SHALL number its values, which Node.js takes only since 24.7, and a test of each push SHALL find one that does.

#### Scenario: Notifications on Node.js 24.0
- **WHEN** Dusk runs on Node.js 24.0.0 and a person turns notifications on in a browser
- **THEN** Dusk stores that browser and its alerts arrive there
