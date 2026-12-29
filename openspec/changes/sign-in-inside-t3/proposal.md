## Why

A Dusk with an access token cannot be signed in to in the window of T3's desktop app. The page stands in a frame there, and a browser sends no `SameSite=Strict` cookie in a frame, so the question for the token comes again and again.

## What Changes

- A sign-in from T3's window gets a cookie of its own, `SameSite=None; Secure; Partitioned`. It stays inside that window and counts only for requests of Dusk's own page. Every other browser keeps the strict cookie.
- The list of sign-ins calls it "T3's window", so a person can tell it from their browser and end it.
- Where T3's window keeps no cookie, the page says to open Dusk in the browser.

## Capabilities

### Modified Capabilities

- `inside-t3`: the sign-in in T3's window.

## Impact

- `server/src/access/sign-ins.ts`, `server/src/access/routes.ts`: the second cookie.
- `packages/shared/src/contracts/access.ts`: the name of the window among the browsers.
- `web/src/lib/access-api.ts`: the page says that it is there, and looks whether the sign-in holds.
