## Why

Setup ends with a code to scan with a phone, and the code leads nowhere. It names an app that does not exist, and on a normal install the address inside it is the phone itself. Beside it stand three store badges and a lock screen with Approve, Speak and Snooze, none of which exist. Someone who types Dusk's address on the phone by hand is refused with "Host not allowed". With an access token set, the token has to be typed on the phone, and again whenever the browser was closed. Nobody can see which phones are signed in, or sign one out.

## What Changes

- The code is a link to Dusk's own address, with a code that works once and for ten minutes. The phone's camera opens it, Dusk asks once, and the phone is signed in.
- Dusk finds that address by itself when Tailscale already carries it to this computer. When it does not, the screen says the one command that is missing and offers no code, since no phone could follow it.
- A signed-in browser stays signed in. The sign-in ends when it was not used for 90 days, when the person signs it out, or when the access token changes. The page never gets the token back.
- Settings lists the phones and browsers that are signed in, with "Sign out" for each, and makes a code for another phone. Signing out also ends the page's live updates and its alerts at once.
- The page that asks for a sign-in takes the code or the access token in one field and says where to find them.
- After signing in, the phone shows how to put Dusk on its home screen.
- The last screen of setup shows what is true: the code, or what is missing. Opened on a phone it says so.
- The address a phone uses is let in only with a sign-in, also when no access token is set.

## Capabilities

### New Capabilities
- `phone-access`: how a phone gets the address, signs in, stays signed in and is signed out.

### Modified Capabilities

## Impact

- New: `server/src/access/` for the sign-ins, the address and their routes, `server/src/adapters/tailscale-serve.ts`.
- `server/src/index.ts`: the check in front of the API, the sign-in route, the live stream and the alert subscription.
- `server/src/onboarding/`: its two phone routes move, its codes stay.
- `packages/shared`: the shape of the phone's code and of the list of sign-ins.
- `web/src`: the page for a link and for a sign-in, the last screen of setup, the reminder in the side bar, a section in Settings.
- A browser signed in before the update signs in once more.
