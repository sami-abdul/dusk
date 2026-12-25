## Why

Agents, people and tools write in Markdown. A whole message is drawn as a page, but the same words also stand in one line: in the list, as a title, in a question's choices, in a notice, in an alert on a locked phone. There the person read the marks: `**Shop**: approve [the plan](https://...)`.

- Each place had a way of its own to take marks out, or none. An alert, the choices of a question that T3 asks, what was answered to it, the title of a card on a phone and the names of due tasks showed all of them.
- Dusk cuts long words for a line. A cut through the middle of a mark leaves half of it, and Markdown then shows the stars.
- Agents write `**Note:**yes`, which Markdown does not take for bold. A whole message showed the stars there too.

## What Changes

- One reader of Markdown for all of them, in `@dusk/shared/markdown`. A page draws the text with it, a line gets its words without a mark, and both close what the writer or a cut left open.
- Lists, tables, headings and code become one line that reads well: "Which colour? Blue, Green".
- Every place that shows words of an agent, a person or a tool uses it, on the page and in what the server sends as an alert.
- What belongs to a path, a name, a sum or code stays: `src/**/*.ts`, `src/__tests__/a.ts`, `snake_case_name`, `2*3*4`, `create_user(**data)`. A path without its stars is another path.

What Dusk stores stays as it was written, because cards are found again by their words. So does what a person types, and what an agent will receive.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: words with marks wherever they are shown.

## Impact

- `packages/shared/src/markdown.ts`, with the parser that the web app already uses.
- `web/src/components/MarkdownText.tsx`, `rich/`, and the places that show a line.
- `server/src/services/push.ts`, `server/src/t3-host/questions.ts`.
