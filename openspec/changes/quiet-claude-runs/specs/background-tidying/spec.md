## ADDED Requirements

### Requirement: Claude Code sends Anthropic no usage figures or error reports while tidying

Dusk SHALL disable usage and error reporting to Anthropic for each Claude Code tidying run without changing the person's own Claude Code settings.

#### Scenario: The plan leaves both variables empty
- **WHEN** Dusk starts Claude Code to tidy and the T3 plan leaves both reporting variables empty
- **THEN** the process receives `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1`
