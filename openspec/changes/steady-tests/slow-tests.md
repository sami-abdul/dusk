# Slow, waiting and timed tests before this change

Taken on 2026-12-23 at commit 2e1de3f. Names are the ones the tests had then.

## A second or more alone

153 tests in 16 files. Milliseconds are the lower of two runs: the file by itself with one worker, and the whole suite with four. Other work was running on the computer both times. `stale-sends`, `t3-backend-pr11` and `t3-host` have only the second. None of the 652 web tests takes a second, and one of the 142 in `packages/shared` does: `brand-usage`, which reads every source file, 1,380 ms.

### automation-and-qa-pr11.test.ts

| ms | Test |
| ---: | --- |
| 4,138 | closes Round 10 review findings across unsynced markdown drafts, cross-contact revisions, post-timeout archive timestamps, othe... |
| 2,777 | closes Round 8 review findings across unsynced T3 siblings, paired timing, exclusion order, RUNNING auth, direct deferrals, ded... |
| 2,142 | closes Round 11 review findings across multi-contact drafts, email revision targets, archived shared-source siblings, delayed n... |
| 2,104 | closes Round 9 review findings across sync approved timestamps, clipped 20-msg timeline, fail-closed receipt reads, draft revis... |
| 1,118 | covers Round 6 decision isolation, snooze confirmation, legacy pairing, durable pre-dispatch receipts, PR links, and real-host... |
| 1,011 | closes Round 7 review and browser QA edge cases across reconciliation, receipts, auth, dedup, subscriptions, and comms |

### contexts.test.ts

| ms | Test |
| ---: | --- |
| 2,272 | does not alert, and showing the context does not replay what was missed |
| 1,392 | closes a snoozed triage card whose issues moved to a hidden context, so it never wakes under the old one |

### host-adapters.test.ts

| ms | Test |
| ---: | --- |
| 2,226 | keeps an open sign-in alert when the readings break and when they disappear |
| 1,322 | is used by the next sync without a restart |
| 1,002 | syncs without naming any optional tool in a check, card or log line |

### keep-running.test.ts

| ms | Test |
| ---: | --- |
| 2,678 | still owns its job when launchd says so at length, with $HOME spelled another way |
| 1,439 | stops its own job after its plist was deleted by hand |
| 1,363 | says so when launchd will not stop the job, and keeps the plist |
| 1,016 | leaves a job alone when its own plist is there but the label was loaded from another |

### linked-accounts.test.ts

| ms | Test |
| ---: | --- |
| 3,096 | an ask that appears after the pass started still reaches Needs You before the account read ends |
| 1,189 | a T3 read that started during the account reads alerts even if they end first |
| 1,077 | a slow linked account does not hold back a new T3 ask or its phone alert |

### linked-messages.test.ts

| ms | Test |
| ---: | --- |
| 1,018 | checks every busy DM and public thread within ten polls with slow histories and repeated pauses |

### live-slice2.test.ts

| ms | Test |
| ---: | --- |
| 3,169 | skips external collectors, short-circuits when DB is unchanged, and reconciles resolved asks & sign-ins immediately while keepi... |
| 2,737 | tracks active runs (running/starting vs completed) on timeline, workstream, and snapshot without leaking excluded threads |
| 1,449 | pages across tied timestamps and a gap of 20 deleted turn items without losing live rows |
| 1,325 | transitions a queued user message through queued -> running -> completed and immediately drops messages removed from turn_items... |

### multi-ask-answer-isolation.test.ts

| ms | Test |
| ---: | --- |
| 4,966 | handles sequential multi-turn resolution without closing remaining open asks on unrelated chatter |
| 4,606 | matches cold import 100% on warm sync (syncNow) and does not falsely close remaining single cards on Pass 3 |
| 4,451 | resolves all 12 answer-isolation scenarios accurately on cold import and repeated syncs |
| 3,661 | matches cold import 100% on warm sync via syncT3Fast (live SSE fast watch path) |

### pr12-r1-mcp-and-durability.test.ts

| ms | Test |
| ---: | --- |
| 6,401 | keeps Status, Undo, Priority and Batch usable across unrelated project syncs but rejects stale tabs |
| 5,364 | revokes the issued session before exiting on SIGTERM |
| 4,628 | reopens a completed turn only for a replacement ask on warm sync and after restart |
| 4,480 | blocks stale fast passes after a successful Settle until a newer unsettled projection arrives |
| 2,707 | pr-wake reopens a PR card for a new ask even when it predates the local closure timestamp |
| 2,610 | only reclaims uncertain 'decide:card-one' on explicit retry after validation and restart |
| 2,537 | pr-wake preserves a repeated ask received while the PR still reports CLOSED and reopens it on OPEN |
| 2,457 | releases the cached guard after a hidden prompt completes in T3 |
| 2,401 | revokes the issued session before exiting on SIGINT |
| 2,393 | uses the live question and CLI on a scoped refusal, completed: true |
| 2,204 | leaves multiple questions for T3 after a scoped refusal and releases the ID for a targeted MCP answer |
| 2,116 | blocks all six non-native sends before reservation while a waiting question is locally locked |
| 2,098 | only reclaims uncertain 'reply:card-one' on explicit retry after validation and restart |
| 2,011 | skips unchanged fast ticks during an active run and picks up completion on the next write |
| 1,976 | blocks all six non-native sends before reservation while a waiting question is locally done |
| 1,908 | rejects a stale plain reply after fast sync replaces only the option description |
| 1,847 | rejects a stale plain reply after fast sync replaces only the text |
| 1,809 | refuses an untargeted fallback when a second prompt appeared during MCP, then releases the reservation |
| 1,780 | protects a live sender and checks for its echo after SIGKILL, delivered: true |
| 1,777 | gives a 15-day-old legacy receipt to the first chronological echo on every page and preserves exact IDs |
| 1,553 | only reclaims uncertain 'comms:draft-one:request_revision' on explicit retry after validation and restart |
| 1,487 | retries '/api/cards/card-one/reply' once when only older and sibling-owned echoes exist |
| 1,374 | question-interrupted fails closed after losing a working reader, restart: true |
| 1,309 | protects a live sender and checks for its echo after SIGKILL, delivered: false |
| 1,274 | emits the new version when only decision items change during a fast sync |
| 1,213 | preserves the uncertain 'decide:card-one' reservation on stale or prompt-blocked retries |
| 1,173 | uses the live question and CLI on a scoped refusal, completed: false |
| 1,086 | preserves the uncertain 'reply:card-one' reservation on stale or prompt-blocked retries |
| 1,080 | blocks all six non-native sends before reservation while a waiting question is locally snoozed |

### pr12-r1-t3-and-decisions.test.ts

| ms | Test |
| ---: | --- |
| 2,820 | handles deploy permission exclusions, last-remaining-ask follow-up answers, and DONE after earlier keep-open replies |
| 2,475 | keeps excluded asks open across cold sync, warm syncNow, and warm syncT3Fast |
| 1,811 | keeps all 26 deferrals open and closes concrete answers across cold sync, warm sync, and /reply |
| 1,710 | syncs 20 busy threads (100 messages each + turn_items + runs) in <3s and avoids re-paging unchanged threads on fast sync |
| 1,179 | enforces lead-in deferral and read-only adjective rules across isGeneralFollowUp, cold/warm sync, and /reply |
| 1,157 | maintains cold/warm 14-ask cap parity (10 open, 4 omitted) AND reports 0 omitted when intermediate sync leaves all 12 visible open |
| 1,127 | resolves only valid answers for the sole remaining open ask across cold, warm full, and warm fast sync |

### pr13-r5-regressions.test.ts

| ms | Test |
| ---: | --- |
| 1,212 | takes a moved Linear issue off yesterday's mixed card the operator left done, while Plane cannot be read |

### qa-polish-final.test.ts

| ms | Test |
| ---: | --- |
| 19,590 | keeps single-ask decision questions and deferrals open across direct T3 (cold/warm) and Inbox /reply while closing real answers |
| 13,210 | handles all 33 three-ask scope scenarios with cold/warm sync parity and preserves Copper vs Copper East |
| 1,284 | validates t3 thread start output strictly and enforces clientRequestId idempotency on POST /api/threads/start |

### slice4-catalog-and-native-input.test.ts

| ms | Test |
| ---: | --- |
| 2,599 | checks every explicit read threadId before reserving an answer or closing the card |
| 1,966 | collects payload $.requestId and questionsHash, submits via t3_pending_request, and closes only when T3 marks it resolved |
| 1,433 | requires the exact requestId on read even with identical questions |
| 1,373 | does not replay an answer after a post-dispatch 503 |
| 1,227 | does not replay an answer after a post-dispatch timeout |
| 1,208 | keeps a replacement question open when an older answer completes under the same ID |

### stale-sends.test.ts

| ms | Test |
| ---: | --- |
| 10,196 | holds the alert of a thread renamed to an excluded title when the exclusion lookup fails |
| 8,377 | asks about a newer draft for a contact whose name is outside ASCII |
| 8,300 | holds the alert when the fresh read and the next periodic read both fail |
| 6,410 | sends after a later message that was cancelled |
| 6,246 | asks about later activity, and I sent this one sends |
| 6,133 | is tried once more, then waits for the normal schedule while other rows change |
| 5,934 | sends a held alert on the next good read while it is still due |
| 5,872 | asks before a revision reply, and Ask for the change anyway with the same request ID sends it |
| 5,741 | confirms a good draft in a 16-day-old thread on the first try |
| 5,656 | refuses a draft whose source message was deleted, also on a retry |
| 5,411 | sends after a later message whose run was rolled back, also when only its turn item names the run |
| 5,391 | asks about a newer draft in a thread older than the scan window, on every try |
| 5,217 | refuses a draft whose run was rolled back while its messages stay |
| 5,215 | refuses a draft edited in T3 in place, with no new message or time, in a thread past the scan window |
| 5,001 | asks again when something newer arrived before I sent this one |
| 4,998 | finds an Email replacement behind more than ten later WhatsApp drafts for the same person |
| 4,971 | refuses a revision for a draft a sync archived |
| 4,879 | sees an open ask rewritten in place through its real message ID |
| 4,853 | looks up a removed request again on the next tick after the lookup failed, with no database change |
| 4,800 | asks when more later drafts came than one read holds and none of them is for this person and channel |
| 4,764 | sends a current draft in a busy thread with a later draft for someone else |
| 4,702 | sends a draft after a default was taken on another card in the same thread |
| 4,694 | refuses a draft whose source message T3 marked deleted, also on a retry |
| 4,647 | asks before a revision request, which Ask for the change anyway then sends |
| 4,571 | sends a good draft in a 16-day-old thread back for revision on the first try |
| 4,551 | asks about a DONE in a thread older than the scan window |
| 4,422 | asks about a scoped "Any updates?" followed by a DONE |
| 4,406 | sends on the first I sent this one |
| 4,388 | asks once about a separate Email draft that mentions updated venue hours, and I sent this one sends |
| 4,280 | sends the Email draft after the WhatsApp draft for the same person was confirmed from the Inbox |
| 4,195 | finds a DONE behind more than ten later messages that only mention DONE |
| 4,064 | does not push a waiting question whose row is gone, from the first miss |
| 3,859 | never sends a draft replaced while the read before the send was out |
| 3,405 | refuses a draft in an archived thread |
| 3,392 | asks about a later message from the user, with its words and time |
| 2,179 | pushes an approval whose request ID has the real shape |

### t3-backend-pr11.test.ts

| ms | Test |
| ---: | --- |
| 3,971 | recovers a delayed user echo for only its target, even with a subsequent RUNNING block |
| 3,922 | leaves the local row and ask intact on discovery, HTTP, protocol or tool errors |
| 3,551 | recovers a delayed agent echo for only its target, even with a subsequent DONE block |
| 3,189 | recovers a delayed agent echo for only its target, even with a subsequent RUNNING block |
| 2,417 | adds context for later assistant prose, including decisions, without changing confirmations |
| 2,289 | closes cached asks and snoozed requests on settlement, then honors reopening |
| 2,281 | keeps equal prompts separate, ignores generic reply inference and closes only confirmed terminal or removed requests |
| 2,211 | retains unresolved grants when markDone is undefined and records each successful reply |
| 1,989 | does not let an older sync resurrect a settlement confirmed by a stateless MCP server |
| 1,906 | keeps recovered links and codes out of storage, push candidates and archived snapshots |
| 1,636 | keeps external actions open after plan approval or deferral until completion |
| 1,588 | requires the same eligible thread and fails closed when the CLI only reports a pending count |
| 1,550 | respects markDone false even on a confirmed reply and permits explicit confirmation or manual resolution |
| 1,544 | rejects ambiguous matches and URLs carrying credentials, unrelated fields or fragments |
| 1,408 | retains unresolved grants when markDone is true and records each successful reply |
| 1,261 | uses one show per page and leaves other text, masks and user messages untouched |
| 1,223 | validates both HTTP paths, returns configured options before sync and clears stale settings |
| 1,192 | retains unresolved grants when markDone is false and records each successful reply |
| 1,109 | organizes the thread through a negotiated MCP session and returns the pruned snapshot |
| 1,103 | locks a pending settlement by thread and releases the lock on failure |
| 1,072 | reports an MCP timeout without changing local state |
| 1,048 | keeps an explicit chat-only prompt open on any card, then permits an ordinary answer |

### t3-host.test.ts

| ms | Test |
| ---: | --- |
| 5,757 | shows the stream's ask within the bound, and alerts once, when the reader is replaced while its check runs |
| 5,436 | shows the stream's ask within the bound, and alerts once, when the reader reads and has not filed the ask |
| 5,407 | shows the stream's ask within the bound, and alerts once, when the reader passes its check and fails to read a thread |
| 3,896 | gives a later run that fails before it starts its own card and one alert, with the first run's start known |
| 3,816 | gives a later run that fails before it starts its own card and one alert |
| 3,422 | pairs this device once, with one code and one session, and keeps its open ask one card with no new alert, through a restart |
| 3,404 | shows the stream's ask within the bound, and alerts once, when the reader answers after its bound |
| 3,403 | shows the stream's ask within the bound, and alerts once, when the reader hangs and ignores SIGTERM |
| 2,998 | shows the stream's ask within the bound, and alerts once, when the reader answers a row without T3's tables |
| 2,992 | shows the stream's ask within the bound, and alerts once, when the reader is removed after its check passed |
| 2,985 | shows the stream's ask within the bound, and alerts once, when the reader answers no rows and exits 1 |
| 2,917 | shows the stream's ask within the bound, and alerts once, when the reader exits 1 |
| 2,905 | shows the stream's ask within the bound, and alerts once, when the reader is not installed |
| 2,880 | keeps an old failed run one card with no new alert when T3 cannot tie its report to the run, through a restart |
| 1,801 | renews this device's session through the t3 command when it nears its end or is rejected, and keeps a long one |
| 1,607 | says a machine is still sending its threads when they come after the wait, and shows them once they arrive |
| 1,601 | waits for a machine paired a moment ago and shows its real threads, not the sample |
| 1,301 | files no card and sends no alert from the stream after a restart until the reader's first check answers |
| 1,268 | moves a placeholder stored before T3 wrote its identity to that identity on the next start |
| 1,010 | keeps an unanswered ask and its hidden context count through more progress than one window holds |
| 1,008 | waits for setup on a fresh install, adds nothing when setup is skipped, and joins once setup completes |
| 1,001 | keeps an unanswered ask through progress messages and a reconnect, and closes it on a real answer |

## Waits for real time

Waits inside a test that moves its own clock are left out: no real time passes there.

| File | Waits, ms | Test |
| --- | --- | --- |
| automation-and-qa-pr11.test.ts | 60 | closes Round 11 review findings across multi-contact drafts, email revision targets, archived shared-source siblings, delayed n... |
| core.test.ts | 400 | reuses a warm VoiceService worker across dictations, recovers after crash, and shuts down on idle |
| history-reads.test.ts | 50 | a helper several tests share |
| history-reads.test.ts | 300 | reads once for an alert that reaches no device, not on every sync |
| linked-accounts.test.ts | 20 | a slow linked account does not hold back a new T3 ask or its phone alert |
| linked-accounts.test.ts | 50, 25 | a T3 read that started during the account reads alerts even if they end first |
| linked-accounts.test.ts | 50, 50 | a dashboard watcher pass that finds an ask during the account reads alerts at once |
| linked-accounts.test.ts | 50 | an ask that appears after the pass started still reaches Needs You before the account read ends |
| linked-messages.test.ts | 5 | bounds concurrent Slack reads, stops on 429 and observes Retry-After on the next pass |
| linked-messages.test.ts | 10, 10 | returns to a fresh mention before older asks when another channel releases a call |
| linked-messages.test.ts | 10, 30 | gives a released call to a waiting fresh mention before a later background check |
| linked-messages.test.ts | 20, 10 | keeps pending checks if another walk throws before the first batch finishes |
| linked-messages.test.ts | 20 | reserves a turn for a tracked DM even when nine channels have unchecked posts |
| live-slice2.test.ts | 180, 120, 220 | starts the fast SSE watch loop only while SSE clients are connected and stops cleanly on disconnect |
| onboarding.test.ts | 20 | reads again on a refresh while a scan that began before a machine was paired still runs |
| onboarding.test.ts | 20, 20 | never lets an ordinary read join or reuse a scan from before a pairing or a change in Connections |
| pr12-r1-mcp-and-durability.test.ts | 8000 | revokes the issued session before exiting on %s |
| pr12-r1-mcp-and-durability.test.ts | 8000 | protects a live sender and checks for its echo after SIGKILL, delivered: %s |
| pr13-r2-regressions.test.ts | 20 | sends one alert when this device's store and its paired stream push the same ask at once |
| stale-sends.test.ts | 400, 1500 | a helper several tests share |
| t3-host.test.ts | state.shellDelayMs, 100, 100, 100, 100 | a helper several tests share |
| t3-host.test.ts | 150 | keeps agent-made, forked, delegated and subagent threads out of the inbox |
| t3-host.test.ts | 100, 150, 150 | keeps a newer ask open when a delayed read still holds only the older one |
| t3-host.test.ts | 150 | opens an ask again when a full read from T3 still waits on it after it was closed by inference |
| t3-host.test.ts | 100 | files a failed run under the same card as this device's reader, so a closed one stays closed and silent |
| t3-host.test.ts | 100 | keeps an unanswered ask and its hidden context count through more progress than one window holds |
| t3-host.test.ts | 150 | sends no live update for a removed thread of a hidden context or one the inbox never held |
| t3-host.test.ts | 100 | still takes a reply for a newer run when a person answered only an older run's report |
| t3-host.test.ts | 300 | waits for setup on a fresh install, adds nothing when setup is skipped, and joins once setup completes |
| t3-host.test.ts | 300 | starts this device with the local fallback on when setup completes and the history reader reads |
| t3-host.test.ts | 300 | remembers a disconnect of this device across a restart until the operator pairs it again |
| t3-host.test.ts | 200 | turns the local fallback on when the operator pairs this device in setup and the history reader reads |
| t3-host.test.ts | 200, 200 | files no card and sends no alert from the stream after a restart until the reader's first check answers |
| t3-host.test.ts | 300 | renews this device's session through the t3 command when it nears its end or is rejected, and keeps a long one |
| t3-host.test.ts | 200, 300 | keeps a disconnect the operator makes while a renewal runs, across a restart |
| t3-host.test.ts | 200 | mints no second code within five minutes when T3 does not accept the first |
| t3-host.test.ts | 300 | reads local history when T3 does not answer, and adds nothing when nothing can be read |
| t3-host.test.ts | 600, 300 | moves a placeholder stored before T3 wrote its identity to that identity on the next start |
| t3-host.test.ts | 300 | keeps this device out after the operator deletes the placeholder, when T3 writes its identity later, until the operator pairs it |
| t3-host.test.ts | 200 | shows one card and sends no alert from the stream while the reader reads this device's history |
| t3-host.test.ts | 200 | asks for no names after a refused list once T3 stopped offering linked machines, so its connection stays open |
| t3-host.test.ts | 200 | drops a linked-machine list that arrives after T3 stopped offering it, and keeps the list empty |
| t3-host.test.ts | 300 | boots with a new home, no kit tools and T3 running, logs no problem, opens setup and pairs only after it |
| t3-host.test.ts | bound.askWaitMs + 300 | shows the stream's ask within the bound, and alerts once, when the reader ${name} |
| t3-host.test.ts | 900, 900 | pairs this device once, with one code and one session, and keeps its open ask one card with no new alert, through a restart |
| t3-host.test.ts | 900, 300 | keeps an old failed run one card with no new alert when T3 cannot tie its report to the run, through a restart |
| t3-host.test.ts | 900, 300, 900 | gives a later run that fails before it starts its own card and one alert${known ? ', with the first run's start known' : ''} |
| t3-host.test.ts | 300 | takes this device offline when T3 stops and back when it starts again on the same profile, with nothing twice |
| workstreams.test.ts | 20 | stops a rate-limit wait and sends nothing more once the read is stopped |
| workstreams.test.ts | 1, 1 | sends one request at a time with a pause between, and reads only the projects a workspace claims |
| oauth-handshake.test.tsx | 30 | a helper several tests share |
| pr12-r1-web-hardening.test.tsx | 0 | 4. attaches expectedPriorAnsweredAt on every decision selection and recovers 409 conflicts by refreshing and keeping unanswered... |
| pr12-r1-web-hardening.test.tsx | 20 | 4. preserves queue slot order on edit (head failed, middle while #1 sending, and across reload) and clarifies OptimisticChatRow... |
| core.test.ts | 300 | reuses a warm VoiceService worker across dictations, recovers after crash, and shuts down on idle (a shell `sleep`) |
| t3-host.test.ts | 50 to 6,000 | the readers that hang, answer late or sleep (a shell `sleep`) |

## Measures speed with a clock

| File | Limit, ms | Test |
| --- | ---: | --- |
| comms-people.test.ts (shared) | 1,000 | groups 5,000 conversations quickly |
| pr12-r1-t3-and-decisions.test.ts | 3,000 twice | syncs 20 busy threads (100 messages each + turn_items + runs) in <3s and avoids re-paging unchanged threads on fast sync |
| pr12-r1-t3-and-decisions.test.ts | 100 and 200 | evaluates a synthetic 500-message thread with 8KB user messages in < 100ms without event-loop freeze |
| pr12-r1-t3-and-decisions.test.ts | 1,500 | evaluates large multi-ask threads with full-body token fallback rapidly without starving the event loop |
| pr12-r1-t3-and-decisions.test.ts | 120 between turns of the event loop | one part of a test named after a review round |
| workstreams.test.ts | 5,000 | stops a rate-limit wait and sends nothing more once the read is stopped |
| t3-host.test.ts | the bound and 2,000 | shows the stream's ask within the bound, and alerts once, when the reader ... |
| t3-host.test.ts | 1,000 | stops the history reader a pending setup preview started, so closing never waits for it |
| t3-host.test.ts | 15,000 | stores a local or link pairing when the reader sleeps, fails or reads |
