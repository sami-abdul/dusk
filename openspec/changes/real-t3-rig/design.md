# Design: what T3 does, and how the tests hold to it

`scripts/t3-rig/README.md` explains the rig and `scripts/t3-check/README.md` the check. This page is about T3's own interface: what Dusk relies on there, and how that is kept true.

## One list of checks

`server/src/__tests__/t3-contract.ts` is a list of checks that run against any T3 server. The part `contract` of the check runs them against both T3 servers of the rig, so a new T3 that answers differently is found there first. The stand-in that the tests talk to, `stand-in-t3.ts`, has to pass the same list, so it cannot be kinder than T3 is. The list imports nothing of the repository, so Node runs it as it is.

The stand-in also reads each row, thread, event and change of the settings it sends with the list's own shapes, and refuses to send what T3 never sends: a state no turn has, a failed thread that names no turn, a row that tells of an older turn, or messages in another order than before. A test that wants such a thing fails at that line, or when the thread is read next. What a test leaves out, the stand-in fills in as T3 does. It does not check linked machines and what T3 says of itself, because tests also give Dusk broken ones and old versions there.

Two smaller ones in `server/src/__tests__/fixtures/` play what the stand-in does not. `linked-machine.ts` is a machine with many threads, a slow line and a list that does not come, and `one-thread.ts` is a thread whose answers get lost on the way. The stand-in fills in their rows, threads, events and errors. All they send goes through the same shapes, and is held to the same two rules: a row tells of the thread's newest turn, and messages keep their order. A test in which one of them sent what T3 never sends fails when it is over. A method that only the stand-in has says so. A test of a T3 that is newer, older or broken says so too, and may then send anything. Rejected: the stand-in in their place, because it would have to play all that too, and the list of checks asks for none of it.

Rejected: a stand-in made from T3's own code, because that code is not ours to hand out. Rejected: recorded answers of a real T3, because they cannot refuse a request that nobody recorded.

## What a real T3 does

Asked of 0.1.17 and 0.1.18-nightly.20261223, which gave the same answers. Where another version is named, that one was asked too.

### Access

- `/.well-known/t3/environment` has `environmentId`, `label`, `platform`, `serverVersion`, `orchestrationProtocolVersion: 2` and `capabilities`, among them `peerLinks` and `linkClientPairing`.
- `/oauth/token` takes a code once. A wrong or used one gives 401, `auth_invalid`, `invalid_credential`. A client that asks for more scopes than the code has gets 200 and only the scopes of the code. Only a request for nothing but scopes the code lacks is refused: 400, `invalid_request`, `scope_not_granted`. A session lasts 30 days.
- `/api/auth/session` always answers 200, with `authenticated: false` when the token is not good.
- A socket ticket is good for five minutes and for more than one socket. Without a token it is refused with 401.
- `/api/auth/clients/revoke` needs `access:write`: 403, `insufficient_scope`, and `requiredScope` names it.
- The sockets of a session that is over close with 1000: at once when it ran out or was ended over HTTP, within a second when T3's own command ended it. Then `/api/auth/session` says `authenticated: false`, a ticket is refused with 401 and `session_expired` or `session_revoked` as its `credentialFailureReason`, and a ticket from before opens nothing.
- The socket refuses a wrong ticket with 401, and another protocol or none with 426, `orchestration_protocol_incompatible`.

### Methods and what they need

| Scope | Methods |
|---|---|
| `orchestration:read` | `server.getConfig`, `server.refreshProviders`, `peerLinks.names`, `subscribeServerConfig`, `getThreadProjection`, `subscribeShell`, `subscribeThread` |
| `orchestration:operate` | `dispatchCommand` |
| `access:read` | `peerLinks.list` |
| `access:write` | `peerLinks.pairClient` |

- Without the scope: a `Fail` with `EnvironmentAuthorizationError` and `requiredScope`.
- An unknown method and a payload with a missing or wrong field: a `Die`. Something that is not JSON: a `Defect`. The socket stays open after all three.
- A thread that is unknown or deleted is an `OrchestrationV2GetThreadProjectionError`.

### Linked machines

- `peerLinks.pairClient` gives a code, or `unsupported` with `link_access`, `unreachable`, `version` or `refused`. An unknown link, one that has ended and a T3 with linking turned off are a `PeerLinkError` with `unknown_link`, `expired` or `disabled`.
- T3 looks in this order: turned off, unknown, ended, less than full access, not reached, other T3 too old. Every access below `full-access` gets `link_access`.
- T3 0.1.11 and older offer `peerLinks` and answer `peerLinks.list`. They do not know `peerLinks.names` and `peerLinks.pairClient`, which came with 0.1.12 and `linkClientPairing`, and answer them as any unknown method.

### Plans

- `server.getConfig` and the first message of `subscribeServerConfig` list every program T3 knows, also those that nobody ever used. After that `providerStatuses` brings the whole list again when something in it changes.
- `auth.status` is `authenticated`, `unauthenticated` or `unknown`. Before T3 has looked, `installed` is false and `status` is `warning`. With the status `error` it has looked and found no program.
- `server.refreshProviders` with an `instanceId` has T3 ask that program anew, and answers with the whole list.

### The list of threads

- `subscribeShell` sends the whole list once. After that come `thread.updated`, `thread.removed`, `project.updated` and `project.removed`.
- Later messages of the kind `snapshot` bring `resolvedRepositoryIdentityRoots` and **no threads**. T3 sends one to everybody when any client opens the list more than a minute after it last read the repositories. A client that takes them for the whole list loses every thread.
- Dusk asks with `omitIdleSubagents` and `omitOlderSettled`. T3 then leaves out subagents that do nothing and settled threads beyond the 25 newest. Such a thread comes as `thread.updated` once something happens in it. A subagent that goes on while the client does not know the thread it came from brings the whole list again. T3 0.1.0 and 0.1.2 leave out nothing.
- Archiving and deleting both arrive as `thread.removed`.
- A row's `status` is the one of its latest turn, or `idle` when there was none. `latestRunId` names that turn, and `latestRunStartedAt` is empty only when it never started. While a message waits behind a turn that runs, the row says `queued`, and only `activeRunId` names the one that runs. When that turn fails, T3 holds what waits until a person sends the next message. Until then the held turns stay `queued` with `queueHeld: true`, and the row says `failed` and names the turn that failed.
- `latestVisibleMessage` is always `null`. A thread's own messages come from reading the thread.
- `pendingRuntimeRequest` holds one request at most.

### One thread

- `getThreadProjection` always has `thread`, without the status fields of the list, and every other list, empty when nobody asked for it.
- Turns come in the order they were asked for. Messages come turn by turn, and in a turn in the order they stand there. So two messages of one moment, which T3 often has, never change places between two reads.
- A message that waits for its turn comes last, and later after the turn it waited for. It keeps the time it was written, so it can be older than the message above it.
- Every message of the agent names its turn in `runId`, but in the thread of a subagent, where it is `null`. An older copy of a message has the same `createdAt`, an earlier `updatedAt` and `streaming: true`.
- An agent's message is done when the agent goes on, with another one or with a tool, or when the turn ends, and its `updatedAt` is that moment. When a person writes into the running turn, the message above theirs is done a moment after theirs was written.
- `subscribeThread` sends a `snapshot` with `projection`, then one `event` for each step.
- Neither of the two holds all of a long thread, and neither says that something is missing. What Dusk no longer sees in a read can still be there, and an ask that waits is only over when something says so.
  - `getThreadProjection` with `acceptPrunedOffWindowMessages`, as Dusk asks, looks at the 75 newest items, and at fewer when those are more than about a megabyte together. A message is one, and so is each use of a tool and the end of a turn. It goes back no further than the tenth newest turn that a person started. From before that it adds what each turn that it looked at began with, the last thing the agent finished saying in it, what it says just now, and the newest message that anybody sent the agent. So after a question, one more word and 80 tools in one turn, a read has what the turn began with and that word, also while the turn runs. It has the last thing said in the newest turn that ended, too, when T3 saved the files of the folder after that turn. So an ask at the end of a turn stays in a read during one long turn after it, and can be missing during a second one.
  - The first value of `subscribeThread` with `acceptBoundedSnapshot` looks at up to 500 items in the same way, or at 75 when none of the 500 is a message of a person that started a turn. It has every message of a turn that runs, and of other turns only those among the items: none at all once a turn with 520 tools is over.
  - What comes from before the items stands behind the rest, by when it was written. `runs` has the turns it looked at, those that run, the newest one and the one with the last plan, so a gap in it proves nothing.
- T3 deletes no message. When a person goes back in a thread, each turn after that point becomes `rolled_back`, with that moment as its end, and the list says so of the newest one. Until another turn begins, a read has the newest such turn, with what it began with and its last word, and nothing of the others. The last turn that stands is there too. So what the agent wrote between the ends of those two is undone, whichever turn it was in.
- The steps of a turn: `run.created` with starting, the person's `message.updated`, `run.updated` with running, the agent's `message.updated` while it writes and when it is done, `run.updated` with completed. `checkpoint.captured` and one more `run.updated` with completed follow up to a second later, also when the next turn has begun by then.

### Who opened a thread

A row of the list says `createdBy: 'user'` and `creationSource: 'web'` of a thread that a person opened in T3, and `agent` and `mcp` of every other one below. What tells these apart is the first message, whose ID is the ID of the thread. `orchestration.getTurnItem` with `turn-item:message:<that ID>` brings it alone, in a few milliseconds and however long the thread is.

| Opened by | ID of the thread | First message |
|---|---|---|
| T3's command, `t3 thread start`, whoever types it | `mcp:<uuid>` | names nobody |
| `t3_thread_launch` of an agent | `mcp:<uuid>`, or `mcp:launch:<hash>` with a request ID | `senderThreadId` |
| `create_threads` of an agent | `thread:mcp:<uuid>:<uuid>:<number>` | another ID, `senderThreadId` |
| an agent of a linked machine | `mcp:<uuid>` or `mcp:launch:<hash>` | `linkedSender`, and a delegated task has `delegatedFrom` in its row |
| a scheduled task | `thread:project:<uuid>:<uuid>` | another ID, `scheduledTaskId`. A person's own task opens it as `user` |
| `delegate_task` | `thread:delegated-task:<...>` | has a parent of the kind `subagent` |
| a fork | `mcp:<uuid>:fork` | has a parent of the kind `fork` |

- `latestUserAuthoredMessageAt` in a row is the newest message that a person wrote themselves, in T3 or in Dusk. It counts neither the prompt of a scheduled task nor T3's own command. An answer to a question of T3 counts, and allowing a command does not.
- T3 notes such an answer as a person's when it came from its page or over a connection. One that its command or its tool `t3_pending_request` brought is an agent's to it, and Dusk answers the T3 of its own computer that way. So Dusk itself notes in which of those threads a person answered from it, and since when.
- A message has no item before its turn begins, so while a turn is `queued` or `preparing` the answer is `null`, as for a thread that is not there.
- A thread that a person moved to another machine stays in the list of the first one, with `handoff.state: 'departed'`. The new one is `thread:import:<hash>`, opened by `agent`, with the person's old messages.

### Commands

- The same `commandId` again gives the same `sequence` and no second message, whatever the second command says.
- T3 tells of the turn that a message starts before it answers the command.
- A text above 120,000 characters is refused with `OrchestrationV2DispatchCommandError`. A blank one is taken.
- `queue_after_active` and `start_immediately` both wait in the queue during a turn. `steer_active` goes into the running turn, whose `userMessageId` is that message from then on. A settled thread is taken up again and runs.
- An archived, a deleted and an unknown thread take no message, each with its own words.

### Streams and restarts

- T3 sends at most eight messages of a stream that the client has not acknowledged, then waits. One acknowledgement lets one more through.
- After T3 restarts, a question that was open stays open while its run is cancelled. An approval does not.
