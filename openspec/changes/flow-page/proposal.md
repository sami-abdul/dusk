## Why

Dusk reads a list that a program of the person's writes, and nobody can see it yet. The person has to find out what is planned, how far each point is, where the work gets stuck and which questions wait for them, and answer those without a search for the right thread.

## What Changes

- A page called Flow beside "Needs you", which is there only while the server has a list. Three views show the points by part, the points by step, and the open changes by what to do with them.
- A press on a color, a step or a group lists what is in it. A press on a row opens its card, with the question, its answers, what is wrong and where it stands.
- An answer goes out with one press, together with what was typed. The notice says "Sent", with Undo for five seconds. An answer that does not get through brings its question and its words back.
- `docs/features.md` and `docs/flow.md` say what the page does.

## Capabilities

### Modified Capabilities

- `flow`: the page, and the way of an answer from it.

## Impact

`web/` and two pages of the docs. The rules come from `@dusk/shared/flow`, the list from `GET /api/flow`, and the answers go to `POST /api/flow/answers` and its Undo. Who has no list notices nothing. No new dependency.
