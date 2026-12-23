## 1. Access token

- [x] 1.1 Failing test: with a token set, a request without it runs only the open routes, for every registered route and for the method each was opened for
- [x] 1.2 Decide the open routes and the sign-in callback from the matched route

## 3. Private on a tailnet

- [x] 3.1 Failing tests: without a token, no closed route runs for a colleague, a guest, a tagged device, Funnel, another proxy, a made-up login or an unknown device
- [x] 3.2 Failing tests: this computer, the owner's devices and the people named in `tailscaleUsers` get in with nothing else to do
- [x] 3.3 Ask Tailscale whose device a request came from, and keep the answer long enough that a slow answer locks nobody out
- [ ] 3.4 The page for somebody who is not let in, looked at in a browser at three sizes, light and dark
- [x] 3.5 Proof with the real Tailscale Serve on a closed test network
- [x] 3.6 README
