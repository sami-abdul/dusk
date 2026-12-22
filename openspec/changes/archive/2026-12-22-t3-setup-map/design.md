## Context

T3's desktop app keeps every environment and route in `connection-catalog.json`, encrypted with Electron safeStorage and read only over desktop IPC. It also holds T3's login tokens. T3's server offers `peerLinks.list` (needs `access:read`) and `peerLinks.names` (needs `orchestration:read`), which list the machines this T3 links to with their addresses.

## Research: reading linked machines' threads through peer links

Read in T3's shipped client (0.1.18 nightly, `ownerWindow-*.js`):

- `peerLinks.subscribeThread`, `peerLinks.threadHistoryPage` and `peerLinks.threadItem` take `{ environmentId, threadId }`. They read one thread whose ID the caller already knows; T3 uses them to show a linked thread inside a local one. No peer-link method lists a linked machine's threads, so Dusk cannot fill its inbox from them.
- `peerLinks.answerRequest` answers a link request turn item (`link`, `use-existing`, `decline`) and needs `access:write`. It is not a reply to an agent's ask.
- `peerLinks.pairClient` takes `{ environmentId }` and returns `{ type: 'credential', environmentId, label, urls, credential, expiresAt }` or `{ type: 'unsupported', reason }`, and needs `access:write`. The credential pairs a client with the linked machine at the link's access level.

So linked machines still need their own pairing, but `pairClient` lets Dusk pair one without the user typing a code.

## Decisions

- Pairing through T3 mints a one-time local session with `access:write` only, makes one `peerLinks.pairClient` call over its own socket, then ends the session in T3 through `/api/auth/clients/revoke`. Rejected: adding `access:write` to this device's standing session, because Dusk would hold the right to link, unlink and pair clients for as long as it runs.
- Route kinds come from each address: a `*.ts.net` host or a 100.64.0.0/10 address is Tailscale, a `*.t3.codes` host is T3 Connect, a private address or `.local` host is LAN.
- The tailnet scan asks each online peer at `https://<magic DNS name>` and `https://<magic DNS name>:3773`, with a short timeout and at most eight at once. It runs only when the user presses the button. Rejected: probing plain http on the tailnet, because Dusk pairs only over https off this device unless `allowInsecureLan` is set; with it set, `http://<tailnet IP>:3773` is asked too.
- The LAN scan is left for a follow-up: HQ ranked it last against the 02:45 PKT deadline.
- The snapshot keeps the history reader for this device and adds each other enabled paired machine's live list as its own workspace, so a machine's threads are never counted twice.

## Corrected at archive, 2026-12-22

Later pull requests changed the code after this change merged. Its spec delta was corrected to match main at 816461b before archiving:

- `t3-setup-map`: the tailnet scan also tries plain http on a peer's tailnet address when insecure LAN is allowed.
