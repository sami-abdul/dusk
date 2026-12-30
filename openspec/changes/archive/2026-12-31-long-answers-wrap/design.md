## Context

The question row uses the recommendation flag for both emphasis and wrapping.

## Goals / Non-Goals

Keep answers legible at every width. Leave sending, ordering and keyboard handling alone.

## Decisions

Use the row button's existing wrapping style for answers. Allow a break inside a word only when needed. Keep fixed controls like "Something else" on one line.

## Risks / Trade-offs

A button can fit even when its text spills out. Check both the button bounds and the text in a browser.
