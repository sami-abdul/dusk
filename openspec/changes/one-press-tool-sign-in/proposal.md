## Why

Linear, Jira, Plane and GitLab each ask a new user to make a key on the tool's website and paste it. A stranger gives up there. Dusk has no app registered with these companies and must not need one. All four now let an app register itself and then sign a person in through the browser.

## What Changes

- "Sign in with Linear" is the first way to connect Linear, Jira, Plane and GitLab. One press opens the company's page in a new tab. The person agrees, the tab says it can be closed, and the row turns to connected by itself with their name. The key stays, behind "Use a key instead".
- Dusk registers itself once per install and service, asks for the narrowest access each service offers, and only reads.
- The session renews quietly before it ends. When it cannot, the row says so and offers the sign-in again. Disconnect deletes the session here and ends it at the service. When the service did not say that it ended it, the person reads what to do.
- It works when Dusk is open on its own computer, over Tailscale and on a phone. Where a service can only send the person back to the computer Dusk runs on, the panel says so first and takes the address of the last page instead.
- Issues read this way land in the same cards and in the same Workstreams as those read with a key, under the same IDs, so a change from one way to the other makes no doubles.
- Changing an issue from Dusk stays a feature of the key. A due issue read with a sign-in has a link to it on its card in place of "Close" and "Tomorrow".
- Where a workspace picks issues by something only a key can read, the tool offers the key and says why.

## Capabilities

### New Capabilities
- `tool-sign-in`: signing in to a tool through the browser with no key and no app registered beforehand, and reading the person's items with that session.

### Modified Capabilities
- `connector-setup`: the sign-in is the first way to connect the four tools.

## Impact

- New: `server/src/connectors/sign-in/` for the flow, the sessions and the readers.
- Small hooks in `server/src/connectors/` (setup, routes, health, disconnect), `server/src/linked-accounts/`, `server/src/collectors/trackers.ts`, `server/src/workstreams/service.ts` and the request guard in `server/src/index.ts`. The older sign-in in `oauth-pkce.ts` makes no local stand-in for the four tools any more.
- `packages/shared/src/contracts/`: the sign-in's types, and `sign_in` as a way to connect.
- `web/src/components/connectors/`: a new `BrowserSignIn` inside `ConnectPanel`, with small changes to the rows and to Settings, Connectors, that show it.
- `web/src/components/inbox/CardDetail.tsx`: the link on a due item that is only read.
- Tests run against a fake company server that follows the same standards. No real service is called.
