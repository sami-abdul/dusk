## Search

Use the points in list order from `placeList` in `packages/shared/src/flow.ts`. Keep lowercase titles, numbers and IDs for the life of that list. Split the query on spaces and other whitespace so a pasted ID keeps its punctuation. Collect the groups in one pass to keep ties in list order. Pass the IDs of open questions at search time so closing a card can reveal its point without rebuilding the index.

## Palette

Share the read in `useFlowList` between the palette and the page for the current revision. With no list, leave the palette alone. Keep the selection and results during a refresh. Stop a read after 20 seconds. When a read finishes, apply the current query. Give the matches to `firstOf` in `CommandPalette.tsx` and prepare labels only for the points it selects.

## Opening a point

Use the address helpers to encode the point ID separately from a question key. Pass it through the same opening path as a notice in `FlowPage.tsx`. Look it up in the current list and check that it is a point. If it has gone, explain that on the page and leave the list available.
