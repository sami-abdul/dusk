## 1. Tests first

- [x] 1.1 Make the stand-in T3 of `t3-host.test.ts` answer as the real one: codes cut to the asking session, sessions made and ended by the command, link lists, real refusals
- [x] 1.2 Failing tests for replies after one press, for T3 Connect addresses, and for step 2 staying while a machine is not connected

## 2. Server

- [x] 2.1 One address rule: T3 Connect host names in full, plain http on Tailscale behind the socket check, hosted pairing links
- [x] 2.2 `t3-links.ts`: the asking session and T3's link list through the `t3` command
- [x] 2.3 `connector.ts`: one press for this device and linked machines, kept states and reasons, repair of read-only and ended sessions
- [x] 2.4 Addresses T3 gives become routes with the machine's session, including the one from `link-state`
- [x] 2.5 Failover within ten seconds, and the way back
- [x] 2.6 Remove Dusk's T3 Connect sign-in

## 3. Page

- [x] 3.1 Step 2: states, reasons, the main button, the way on without a machine, Enter and step markers
- [x] 3.2 Connections: the same states and press, and the dialog without the sign-in tab
- [x] 3.3 A card of a machine that can only be read says so in place of the reply box
- [x] 3.4 README, specs and checks that name the old button

## 4. Check on real T3

- [x] 4.1 Both machines, each route cut in turn and back, a machine asleep, stopped and removed, wrong and expired codes, two linked machines at once, an older T3, and a read-only pairing from the build before
- [x] 4.2 Step 2 and Connections in a browser at three sizes, light and dark, by keyboard, with slow and failing answers
- [x] 4.3 Pass typecheck, tests, build and `openspec validate --all --strict`

## 5. What the review before the merge found

- [x] 5.1 Setup waits for a machine that can be read and not answered, says where the right to answer comes from, and lets the person go on by choice
- [x] 5.2 A machine that wakes up later brings its threads to the import step
- [x] 5.3 This device does not count as connected while only its history can be read
- [x] 5.4 A disconnect ends this device's session in T3, stops a press that runs, and says where the rest is ended
- [x] 5.5 The marker of any later step asks what the main button asks, and every linked machine is listed
- [x] 5.6 Only a T3 that cannot be asked ends the looking for linked machines, and the words after a disconnect name the entry of an earlier version too
- [x] 5.7 The same on real T3, in Dusk's interface and on the screen

## 6. What a walk on real T3 found after the merge

- [x] 6.1 T3 opened only after step 2 did: setup waits until T3 has named its links, whatever its command said before
- [x] 6.2 The line under the title of step 2 says again what it said before this change
- [x] 6.3 The look for more machines is offered only where Tailscale is on, in words that need no knowledge of Tailscale

## 7. How a machine is reached, said on the screen

- [x] 7.1 Each row says before the press over which routes it goes, and what T3 Connect does afterwards
- [x] 7.2 With Tailscale off or missing here, the row says only that, and the words change as soon as it is on
- [x] 7.3 A connected machine names the route in use, those in reserve and the better one it switches to, in setup and in Connections
- [x] 7.4 The same on two linked T3 servers: Tailscale off before the press, on, connected, cut, and T3 Connect takes over on the screen

## 8. What the first stranger met

- [x] 8.1 The row of a machine that does not answer names a closed T3 there, beside sleep and no network
- [x] 8.2 A link or an address that works only on its own machine is named as that before it is tried, with what connects the machine
- [x] 8.3 A machine that setup went on without, or that was linked later, gets one quiet card with the press that connects it, and none after a no
- [x] 8.4 This computer goes by the name its person gave it on every screen
- [x] 8.5 A step opens at its top on a phone
- [x] 8.6 The card and the refused link on two linked T3 servers

## 9. The name in T3's list of clients

- [x] 9.1 Every session says Dusk's name and this computer's in T3, whichever way it was made, and the server keeps that name with the connection
- [x] 9.2 A disconnect and the removal name the entries to revoke as T3 lists them
- [x] 9.3 The stand-in for T3 keeps a client's name as T3 does, and the checks that run on real T3 servers ask for it
- [x] 9.4 T3's own list on two linked T3 servers, connected with a press and with a link, before and after

## 10. A connection is renewed before it ends

- [x] 10.1 In the last seven days the next session is got the way of a press, with the same permissions, and takes the place of the one in use once that machine takes it
- [x] 10.2 One that ended, was revoked in T3 or was disconnected stays so, also when that happens during a renewal
- [x] 10.3 The same on real linked T3 servers: renewed, revoked before and during it, asleep and back, and T3 here closed
