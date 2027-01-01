## Context

Dusk already sets variables for Claude Code after it reads the plan from T3.

## Goals / Non-Goals

Turn off both reports for tidying. Leave Codex, Antigravity and the person's own sessions alone.

## Decisions

Set `DISABLE_TELEMETRY` and `DISABLE_ERROR_REPORTING` to `1` in `CLAUDE_ANSWER_ONLY_ENV`. These values take precedence even when the plan supplies empty strings.

## Risks / Trade-offs

Blocking all nonessential traffic could also keep Claude Code from fetching company settings. The two specific switches avoid that risk.
