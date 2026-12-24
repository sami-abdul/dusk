## 1. Name every machine

- [x] 1.1 The scan's answer lists each machine with its name, its threads and its state
- [x] 1.2 A scan is not reused while a machine is still sending, or after a machine changed its state

## 2. A shorter list, and time for a long one

- [x] 2.1 Ask T3 to leave out idle agent-made threads and older settled ones
- [x] 2.2 Give up on a first list only when nothing arrives for a while, and count the machine as connecting meanwhile
- [x] 2.3 Check both T3 versions on this host, and what a T3 that does not know the options does
- [x] 2.4 Checks of an address, reads and replies wait as long as a slow line brings something, up to a limit
- [x] 2.5 A machine whose clock is behind connects
- [x] 2.6 A machine whose newer T3 says something new of itself connects
- [x] 2.7 Connecting a machine sends no alert for the threads that already wait there

## 3. The import step keeps up

- [x] 3.1 Read again while a machine is still sending, also when others are already shown
- [x] 3.2 A machine paired on any screen is read by itself

## 4. Check

- [x] 4.1 The whole path for a second machine on two real T3 servers: list, card, answer, card closed, offline and back, restarts
- [x] 4.2 A machine with 5,000 threads, and one on a slow line
