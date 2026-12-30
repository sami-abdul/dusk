## Context

The server accepts up to 100 card IDs in a GET request. The path and bulk changes allow longer IDs than this lookup. A hundred encoded IDs can also exceed the HTTP header limit before the request reaches the route.

## Goals / Non-Goals

Keep the current GET route, response, access checks and draft storage. Leave the rules for answering a T3 request alone.

## Decisions

Use one ID limit for card paths, bulk changes and the lookup. Count each query field after URL encoding. Reserve half of the usual 16 KiB for headers. Keep the count limit for short IDs. A single longer field travels alone.

## Risks / Trade-offs

A page with many long IDs makes more requests. Each group keeps its own result, so a failed request does not hide the answers for other groups.
