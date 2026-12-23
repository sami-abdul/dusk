## Context

`POST /api/onboarding/scan-preview` reads this device's T3 through the history reader and every other paired machine through its live thread list. A machine's list comes as one message on `orchestration.subscribeShell`, right after Dusk connects.

T3 0.1.17 and 0.1.18 take two options for that list. `omitIdleSubagents` leaves out subagent threads that are idle. `omitOlderSettled` leaves out settled threads beyond the 25 newest, unless they are pinned, snoozed or still running something. Dusk shows none of the threads these options leave out.

## Decisions

- **The machines are a list of their own in the answer.** Workspaces can be renamed and merged, and a machine without threads has none. Rejected: a state on each workspace.
- **A fifth state, `signed_out`.** A machine that no longer takes its pairing stays away until the person pairs it again, while an offline one comes back by itself. Rejected: counting both as offline.
- **A machine that sent its list and then went away keeps its number.** Those threads are in the total, so the numbers of all machines add up to it.
- **A scan with a machine still sending is not kept.** An ordinary read a moment later would otherwise miss that machine for twenty seconds. The kept scan also ends when a machine changes its state.
- **Every T3 is asked for the short list.** On both versions a machine with 5,000 threads sends 0.3 MB in place of 10.8 MB, and what is missing are idle agent-made threads and older settled ones, nothing else. T3 0.1.0 and 0.1.2, which know neither option, take no notice of them and send the whole list. So Dusk sends both without a look at what a server offers. Rejected: sending them only where T3 says it knows them, one more thing to go wrong for the same result.
- **Bytes, not messages, show that a list is arriving.** The list is one message, and nothing else gets through until all of it is here, not even the answer to a Ping. So the connection counts as alive while its socket receives more than signs of life, which are the answers to Pings and what a relay sends of its own. Rejected: a longer fixed limit, since any limit is too short for some line and too long for a dead one.
- **A minute without anything but answers to Pings ends a first load.** T3 can take long to put its list together after a restart. Starting over makes it begin again.
- **A check that gets no answer says nothing while the connection brings something.** The list fills a slow line, so the check of the same address runs into its limit. It ended the connection, and the list began again. A T3 that refuses the pairing still counts, since that answer did get through. The error page of a relay does not, since the connection shows that T3 is there. Rejected: no checks while a list arrives, because a pairing that ended meanwhile would go unseen.
- **Reads and replies wait as long as the line brings something, up to a limit.** Right after the list come the reads of idle threads, four at a time, and together they can weigh more than the list. With eight seconds for each, those at the back failed and were tried again for nothing. A person waits about half a minute at most for each answer. A reply needs two, the read of the thread and the sending, so a minute, and a repeated one looks for the earlier try first. Nobody waits for the read of an idle thread. Rejected: no limit, since T3 may never answer one request while others go on.
- **A machine that was offline stays so until its list arrives.** T3 taking the connection is no news yet, and neither are its settings, which come at once. Some take it again and again and never send a list, and the machine would then change between offline and connecting without end.
- **A ticket is used without a look at its end.** T3 gives one for each connection, and Dusk uses it at once. Its end is a time of that machine's clock. When that clock was some minutes behind, as on a Windows computer whose Linux slept, Dusk took each new ticket for an old one, and the machine never connected.
- **Settings that cannot be read are left out.** T3 says on the same connection which providers it has and which addresses it can be reached on. Dusk ended the connection over one entry it did not know, so a newer T3 that adds a kind of address would take all threads and cards of that machine with it. T3 declares these lists as open to new entries, and its own client drops what it does not know. A machine whose settings name another ID is still refused. Rejected: taking an address of an unknown kind, since nothing says what it is for.

## Risks

- A machine that goes away in the middle of its list shows as connecting for some 25 seconds more, or for a minute on Dusk's first try after a start. A better address that answers still takes over after some seconds.
- T3 can send a new full list in the middle of a connection when it leaves threads out. Dusk takes it as any full list, and reads every idle thread again. It is rare.
