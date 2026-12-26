## Why

Setup now says how to open Dusk on a phone, but not how to get in without typing. The address has to be set in a file by hand, and somebody who types it on the phone before that is refused with "Host not allowed". With an access token set, the token has to be typed on the phone, and again whenever the browser was closed. Without one, only devices that Tailscale gives to the owner get in, and anybody else has to be named in a file. Nobody can see which phones are signed in, or sign one out. The server still makes codes for a phone app that does not exist.

## What Changes

- Setup and Settings show a code to scan. It is a link to Dusk's own address, with a code that works once and for ten minutes. The phone's camera opens it, Dusk asks once, and the phone is signed in.
- Dusk finds that address by itself when Tailscale already carries it to this computer, with no setting and no restart. When it does not, the screen says the one command that is missing and offers no code, since no phone could follow it.
- A signed-in browser stays signed in. The sign-in ends when it was not used for 90 days, when the person signs it out, or when the access token changes. The page never gets the token back.
- Settings lists the phones and browsers that are signed in, with "Sign out" for each, and makes a code for another phone. Signing out ends the page's live updates and its alerts at once, and leaves nothing of the person's on the phone.
- The page that asks for a sign-in takes the code or the access token in one field and says where to find them.
- After signing in, the phone shows how to put Dusk on its home screen.
- Wrong tries are limited, and no stranger can use that limit to keep the owner out.
- One press sets Tailscale up when it is there and does not carry Dusk yet.

## Capabilities

### New Capabilities
- `phone-access`: how a phone gets the address, signs in, stays signed in and is signed out.

### Modified Capabilities

## Impact

- New: `server/src/access/` for the sign-ins, the codes, the limit, the address and their routes, `server/src/adapters/tailscale-serve.ts`.
- `server/src/index.ts`: `letInAs` and `stillLetIn` get one more kind, the sign-in route moves out, the hosts and origins the server answers to can gain the address found.
- `server/src/live-pages.ts`: an open page keeps who it was let in as, and can be ended by that.
- `server/src/onboarding/`: its two phone routes and its codes move. The variables for store links are gone with them.
- `packages/shared`: the shape of the phone's code and of the list of sign-ins.
- `web/src`: the page for a link and for a sign-in, the last screen of setup, the reminder in the side bar, a section in Settings.
- A browser that was signed in with the access token before the update signs in once more.
