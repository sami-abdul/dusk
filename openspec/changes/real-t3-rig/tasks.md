## 1. The rig

- [x] 1.1 Two T3 servers in containers from one program file each, with their own data, names and three addresses
- [x] 1.2 Link them through T3's own commands, and run Dusk from a commit or a folder next to "Laptop"
- [x] 1.3 A scripted agent and made-up content for every state the inbox shows
- [x] 1.4 Commands to add a thread, post an agent message, cut an address, take a machine offline, restart T3 and Dusk, and choose each machine's T3 version
- [x] 1.5 Several rigs at once, and a machine with 5,000 threads
- [x] 1.6 The guide, followed word for word from an empty start
- [ ] 1.7 Go easy on the host: rigs start in turn, a fourth one waits, and one that nobody uses goes down with its data kept

## 2. The suite

- [ ] 2.1 `pnpm test:real-t3` for the main flows on both T3 versions, skipped with one clear line without a T3 program

## 3. The strict stand-in

- [ ] 3.1 Compare permissions, message kinds and order, errors and limits with the real server
- [ ] 3.2 Make the stand-in refuse what the real server refuses, and fix or list each test that breaks
