## Context

The history reader filters threads in SQL. The link lets go of threads that belong to agents.

## Goals / Non-Goals

Both readers must agree as soon as the list arrives. The list cannot admit an excluded thread or name one on another computer.

## Decisions

Keep the IDs and the time of the first reading in the inbox store. Check the IDs in memory and reconsider the local rows when a reading adds one. Use the existing alert keys for questions that both readers find.

## Risks / Trade-offs

A new reading can overlap a look at T3. Ask for a fresh pass so a cached answer cannot hide a question.
