## Context

Measured on two real T3 versions, 0.1.17 and 0.1.18 nightlies, with linked machines:

- `peerLinks.pairClient` gives a code with T3's default permissions, cut to those of the session that asks. A session without `orchestration:operate` gets a code that cannot reply.
- `t3 auth session issue` makes a session with named permissions, and `t3 auth session revoke <id>` ends it. A session cannot end itself over T3's interface: `POST /api/auth/clients/revoke` answers 403 `insufficient_scope` without `access:write`, and 403 `current_session_revoke_not_allowed` with it. So today's Pair leaves one behind each time. A session token carries its own ID in clear, and `t3 auth session revoke` ends that one alone, with T3 open or closed.
- `t3 environment list --json` names the linked machines, their addresses and whether they answer, with no session at all. It takes about a second, and up to 12 seconds when a machine is asleep. `pairClient` takes 10 seconds to say that a machine is asleep.
- `GET /api/connect/link-state` gives a machine's T3 Connect host name to a session with `relay:read`.
- A machine's T3 Connect host is `<stage>-<hex>.t3coderelay.com`, with the stage `prod` for released builds. `*.t3.codes` hosts are T3's own services, never machines.
- T3 links a plain http address only on `*.ts.net`. Without Tailscale Serve that is the only Tailscale address a machine has.

## Decisions

- **The asking session comes from `t3 auth session issue`** with reading, replies, `access:write` and `relay:read`, for two minutes, and is always ended with `t3 auth session revoke`. The machine is then asked for reading, replies and `relay:read` only. Rejected: adding `access:write` to this device's standing session, which would let Dusk manage T3's access for as long as it runs. Rejected: a pairing code for that session, because nothing can end it.
- **`relay:read` on each machine.** It is the one permission that shows the machine's T3 Connect address, and it shows nothing else Dusk keeps. The account ID in the same answer is not read.
- **One session per machine, on every address.** All addresses reach the same T3, so a code is used once and its session is stored for each address that answers with the machine's ID. Rejected: a code per route, which made the person pair the same machine three times.
- **Addresses come from T3 alone**: this device's link, the machine's own `directEndpoints` and `link-state`, or a pairing link the person pasted. A machine the tailnet scan found, or that only another machine links to, takes a pairing link from its own T3, not a bare code sent to a found address.
- **Tailscale before LAN before T3 Connect.** Tailscale is encrypted and works from anywhere. The route the person prefers in Connections still comes first.
- **Plain http over Tailscale is allowed behind a check on the socket.** Before a byte is sent, the connection's own address must be one of this device's Tailscale interface. With Tailscale off, a `100.x` or `*.ts.net` address could be anyone's on the local network, so the connection is dropped. Rejected: refusing plain http, because most Tailscale links in T3 are plain http. Rejected: asking the `tailscale` command, because that check and the connection could disagree.
- **Failover watches the route in use.** Every three seconds, while another route could take over, the machine's public description is read with a limit of two seconds, then once more with one and a half. After two misses the others are asked, and the first that answers now takes over. When none does, the route in use stays, because a busy T3 is slow on every address. Rejected: a shorter socket heartbeat, which would cut off a long thread list on a slow link. T3 Connect in reserve is checked once a minute, since each check goes through T3's relay.
- **States and reasons live on the server.** `POST /api/environments/connect` starts the presses and answers at once, so a reload, a second window and Connections show the same. The page asks for the map every second while something moves and every five otherwise. Rejected: a request that lasts as long as the press, because a browser opens six connections to a host and a sleeping machine would hold one for ten seconds.
- **Setup and Connections read their machines from the setup map alone**, with the same words and buttons. The old page state in `live-sources.ts` goes.
- **Only the main button moves setup on.** A machine's own button connects that machine and leaves the person where they are.
- **T3's list is read before this device is connected** with `t3 environment list`, in the background, at most every 30 seconds while a screen shows the machines, and after each press. The map answers at once and says that it is still looking. The command may take a minute, because nobody waits for it, and a run that fails is followed by another ten seconds later. Only the answer that T3 cannot be asked this way ends the looking. T3 from before 0.1.4 gives it: its command has no `environment`, and refuses `--json`. Rejected: waiting for the list, because one sleeping machine would hold the screen for 12 seconds. Rejected: ending the looking after a failed run, because on a slow computer setup then went on by itself before it had named one linked machine.
- **Step 2 loses the route buttons and the include toggle.** The best route is used without the person, and both choices stay in Connections.
- **T3 on this device closed.** Every linked machine that is not connected waits for it, says so, and can be connected as soon as T3 answers. A machine that is connected already keeps its own connection.
- **A closed T3 whose history can be read is a state of its own.** Its threads show, so it is not asleep, and no answer reaches it, so it is not connected. Setup waits for it.
- **A disconnect ends what this device can end.** T3's own command ends this device's session. For another machine the person is told where to revoke Dusk, because no T3 lets a session end itself. Rejected: `/api/auth/clients/revoke-others`, which would end every other client of the person. Rejected: asking each machine for `access:write`, which would let Dusk manage its access and still not end its own session.
- **A press that is cut off stores nothing.** A disconnect aborts it. When the other T3 had taken the code by then, that access is named with the rest.
- **The import step reads again until it has every machine it can read**, a second after each answer and for a minute at most. Rejected: reading for as long as setup is open, because each read asks every machine. A read nobody asked for never takes threads off the screen.
- **Ten presses at a time**, so a long list does not ask T3 for sixty codes at once. T3 has no limit on links. Dusk reads the first 1,000.

## Risks

- The access of a machine that was disconnected lasts until the person revokes it there, or for 30 days at most. The same holds for the session a machine had before it was connected again. T3 gives no other way.
- `t3coderelay.com` is written into the code. If T3 moves its relay to another domain, T3 Connect addresses are named as unusable until this rule changes. LAN and Tailscale are not touched.
- A machine that answers its public description but not its stream counts as answering. The stream's own heartbeat still finds that, after at most 24 seconds.
