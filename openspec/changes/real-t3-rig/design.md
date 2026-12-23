# Design: the suite and the strict stand-in

The rig is done, and `scripts/t3-rig/README.md` explains it. This page is for the two parts after it.

## Where this stands

- `server/src/__tests__/t3-contract.ts` is written: 21 checks of what Dusk relies on in T3's interface. It has not run yet, against a real T3 or against the stand-in.
- The stand-in, the suite and the switch of `t3-host.test.ts` are designed below and not written.

## One list of checks for both

`t3-stand-in.test.ts` will run the checks against the stand-in, and `pnpm test:real-t3` runs the same ones against real T3 servers. So the stand-in cannot be kinder than T3 is, and a new T3 that behaves differently fails there first. The file imports nothing of the repository, so Node runs it as it is.

Rejected: a stand-in made from T3's own code, because that code is not ours to hand out. Rejected: recorded answers of a real T3, because they cannot refuse a request that nobody recorded.

## What a real T3 does

Measured on 0.1.17-nightly.20261217 and 0.1.18-nightly.20261223, which gave the same answers.

### Access

- `/.well-known/t3/environment` has `environmentId`, `label`, `platform`, `serverVersion`, `orchestrationProtocolVersion: 2`, `databaseMigration` and `capabilities`, among them `peerLinks`, `linkClientPairing` and `wsAckWindow: 4`.
- `/oauth/token` takes a code once. A wrong or used one gives 401, `auth_invalid`, `invalid_credential`. A client that asks for more scopes than the code has gets 200 and only the scopes of the code. An unknown scope is dropped, and no scope at all means all of them. Only a request for nothing but scopes the code lacks is refused: 400, `invalid_request`, `scope_not_granted`. A session lasts 30 days.
- `/api/auth/session` always answers 200, with `authenticated: false` when the token is not good.
- A socket ticket is good for five minutes and for more than one socket. Without a token it is refused with 401.
- `/api/auth/clients/revoke` needs `access:write`: 403, `insufficient_scope`, and `requiredScope` names it.
- The socket refuses a wrong ticket with 401, and another protocol or none with 426, `orchestration_protocol_incompatible`.

### Methods and what they need

| Scope | Methods |
|---|---|
| `orchestration:read` | `server.getConfig`, `server.getSettings`, `peerLinks.names`, `subscribeServerConfig`, `getThreadProjection`, `getArchivedShellSnapshot`, `subscribeShell`, `subscribeThread` |
| `orchestration:operate` | `dispatchCommand`, `launchThread` |
| `access:read` | `peerLinks.list` |
| `access:write` | `peerLinks.pairClient` |
| `settings:write` | `server.updateSettings` |

- Without the scope: a `Fail` with `EnvironmentAuthorizationError` and `requiredScope`.
- An unknown method and a payload with a missing or wrong field: a `Die`. Something that is not JSON: a `Defect`. The socket stays open after all three.
- An unknown link is a `PeerLinkError` with `unknown_link`. A thread that is unknown or deleted is an `OrchestrationV2GetThreadProjectionError`.

### The list of threads

- `subscribeShell` sends the whole list once. After that come `thread.updated`, `thread.removed`, `project.updated` and `project.removed`.
- Later messages of the kind `snapshot` bring `resolvedRepositoryIdentityRoots` and **no threads**. T3 sends one to everybody when any client opens the list more than a minute after it last read the repositories. A client that takes them for the whole list loses every thread.
- `location` is always `active`. Archiving and deleting both arrive as `thread.removed`.
- `latestVisibleMessage` is always `null`. A thread's own messages come from reading the thread.
- `thread.patched`, `cursor`, `synchronized` and `snapshot-required` come only to clients that ask for them.

### One thread

- `getThreadProjection` always has `thread`, without the status fields of the list, and every other list, empty when nobody asked for it.
- `subscribeThread` sends a `snapshot` with `projection`, `historyCursor`, `hasMoreHistory` and `latestLocalTurnOrdinal`, then one `event` for each step. `text-delta` comes only on request.
- The steps of a turn: `run.created` with starting, the person's `message.updated`, `run.updated` with running, the agent's `message.updated` while it writes and when it is done, `run.updated` with completed. `checkpoint.captured` and one more `run.updated` follow later.

### Commands

- The same `commandId` again gives the same `sequence` and no second message, whatever the second command says.
- A text above 120,000 characters is refused with `OrchestrationV2DispatchCommandError`. A blank one is taken.
- `start_immediately` during a turn waits in the queue. A settled thread is taken up again and runs.
- An archived, a deleted and an unknown thread take no message, each with its own words.
- `createdBy: 'agent'` over a person's session becomes `user`.

### Streams and restarts

- T3 sends at most eight messages of a stream that the client has not acknowledged, then waits. One acknowledgement lets one more through.
- After T3 restarts, a question that was open stays open while its run is cancelled.

### Values

- Runs: `preparing`, `queued`, `starting`, `running`, `waiting`, `completed`, `interrupted`, `failed`, `cancelled`, `rolled_back`. In the list also `idle`.
- Requests: `command`, `file-read`, `file-change`, `mcp-elicitation`, `permission`, `dynamic_tool_call`, `user_input`, `auth_refresh`, each `pending`, `resolved`, `expired` or `cancelled`.
- Agents: `ready`, `warning`, `error`, `disabled`. The tests also use `busy`, which T3 does not have.
- Links: access `read-only`, `approval-required`, `auto-accept-edits`, `auto` or `full-access`, and status `reachable`, `unreachable` or `expired`.
- `pairClient` answers with a credential, or with `unsupported` and the reason `link_access`, `version`, `refused` or `unreachable`.

## The stand-in

`mockServer` moves out of `t3-host.test.ts` into `t3-stand-in.ts` and keeps its handles, so the tests change little. It becomes strict like this:

- Each exchange of a code makes a session of its own with the scopes the code has. A code works once, so the made-up `t3` command makes a new one each time.
- Every method checks its scope and its payload and refuses in T3's words.
- A stream stops after eight messages without an acknowledgement.
- `update()` fills in what T3 always sends and refuses what T3 never sends. A message that a test puts into a row of the list goes into the stored messages of that thread, and the row says `null` as T3's does.
- A thread that no test announced is unknown.
- The answers of an older T3 without linked machines appear only in the tests about it.

`t3-host.test.ts` has 56 calls of `update()` and 40 lines with `latestVisibleMessage`. One test, "pairs with the usual scopes when T3 offers linked machines but will not grant reading them", is about a refusal that a real T3 never gives.

## The suite

`scripts/t3-rig/suite.mjs` uses `node:test`. It runs twice, one after the other: the newest T3 on Laptop with the oldest on Studio, then the other way round. Without `T3_RIG_PROGRAM` it prints one line and ends with 0. The flows, in this order:

1. A new Dusk finishes its setup. Laptop pairs by itself, and Studio is found and paired.
2. The threads and cards of both machines are the ones T3 lists.
3. They stay for ten minutes while something opens the list more than once a minute, so T3 sends its repository messages. `--minutes` shortens this.
4. An answer from Dusk arrives in the right thread, and once, also when Dusk sends the same request again. The ask closes, and also when a person answers it in T3.
5. Studio goes offline and comes back. One of its addresses is cut and the others go on.
6. Dusk restarts, then T3 restarts, and both are as before.
7. The checks of `t3-contract.ts`, on each machine.

## Still to find out

- What T3 does with a session that has expired, and with a link whose access is narrower than `full-access`.
- Whether a code is used up by `scope_not_granted`.
- `localCredential` in `server/src/t3-host/adapter.ts` gives T3's command five seconds. On a busy computer it took fifteen, and Dusk then waits five minutes before it tries again.
