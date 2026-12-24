## 1. Server

- [x] 1.1 Sign-ins: make, accept, slide, list, end; ended by another access token; work without one
- [x] 1.2 The rule in front of the API and of every alert knows a sign-in, and a proxied request that asks for this computer is a stranger
- [x] 1.3 The address: from the settings, or from Tailscale with no setting and no restart; an old name is forgotten
- [x] 1.4 One route signs in with a code or the token; wrong tries are limited and cannot lock the owner out
- [x] 1.5 The list and signing out, which ends streams and alerts and keeps the device out
- [x] 1.6 The phone's code as a link, or what is missing; the old phone routes are gone
- [x] 1.7 The rule is asked again right before a request acts, and a request has five minutes to arrive
- [x] 1.8 It is asked once more before a file, a key or a machine is stored

## 2. Pages

- [x] 2.1 The page of a link: takes the code out of the address, one press, then the home screen
- [x] 2.2 The sign-in page: one field, plain words, no "Reconnecting"
- [x] 2.3 Nothing stays on a phone that was signed out, and typed text survives a refusal that is none
- [x] 2.4 The last screen of setup, on a computer and on a phone
- [x] 2.5 Settings: signed-in phones and browsers, sign out, add a phone
- [x] 2.6 The reminder in the side bar opens the same
- [x] 2.7 README: how a phone gets in
- [x] 2.8 Settings: the alerts from before the update, and a button that ends them

## 3. Checks

- [x] 3.1 In a browser against a real server with a proxy that stands in for Tailscale: scan, sign in, close, open again, sign out, code used twice, code too old, network gone at the press
- [x] 3.2 Pictures at the phone sizes and on a computer, light and dark

## 4. One press for Tailscale, the second pull request

- [ ] 4.1 A button that runs the shown command, takes a free https port, never replaces what is there and never uses Funnel
- [ ] 4.2 Tailscale's own link when https is not allowed on the tailnet yet, and its words when it refuses
