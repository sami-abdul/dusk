# tidying-plan-per-profile Specification

## Purpose
How the plan that a person picks for tidying is kept for each T3 profile of the computer.

## Requirements

### Requirement: Each T3 Profile Keeps Its Own Tidying Plan
The plan, model and effort a person picks for tidying SHALL be kept for the T3 profile they were picked under. A pick under another profile SHALL NOT change it, and it SHALL count again when T3 is back on that profile.

#### Scenario: Two profiles on one computer
- **WHEN** a person picks a plan under profile A, then T3 runs profile B and they pick another plan there
- **THEN** tidying uses B's plan under B, and A's plan with its model and effort once T3 is back on A

#### Scenario: A pick from an earlier version
- **WHEN** an inbox holds one pick recorded by an earlier version
- **THEN** it stays the pick of the profile it was made under
