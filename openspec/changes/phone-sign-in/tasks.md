## 1. Server

- [ ] 1.1 Sign-ins: make, accept, slide, list, end; ended by another access token; work without one
- [ ] 1.2 The rule in front of the API and of every alert knows a sign-in, and a proxied request that asks for this computer is a stranger
- [ ] 1.3 The address: from the settings, or from Tailscale with no setting and no restart; an old name is forgotten
- [ ] 1.4 One route signs in with a code or the token; wrong tries are limited and cannot lock the owner out
- [ ] 1.5 The list and signing out, which ends streams and alerts and keeps the device out
- [ ] 1.6 The phone's code as a link, or what is missing; the old phone routes are gone

## 2. Pages

- [ ] 2.1 The page of a link: takes the code out of the address, one press, then the home screen
- [ ] 2.2 The sign-in page: one field, plain words, no "Reconnecting"
- [ ] 2.3 Nothing stays on a phone that was signed out, and typed text survives a refusal that is none
- [ ] 2.4 The last screen of setup, on a computer and on a phone
- [ ] 2.5 Settings: signed-in phones and browsers, sign out, add a phone
- [ ] 2.6 The reminder in the side bar opens the same
- [ ] 2.7 README: how a phone gets in

## 3. Checks

- [ ] 3.1 In a browser against a real server with a proxy that stands in for Tailscale: scan, sign in, close, open again, sign out, code used twice, code too old, network gone at the press
- [ ] 3.2 Pictures at the phone sizes and on a computer, light and dark

## 4. One press for Tailscale, the second pull request

- [ ] 4.1 A button that runs the shown command, takes a free https port, never replaces what is there and never uses Funnel
- [ ] 4.2 Tailscale's own link when https is not allowed on the tailnet yet, and its words when it refuses
