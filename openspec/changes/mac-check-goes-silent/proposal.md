## Why
The Mac check of `main` failed twice with "said nothing for 20 minutes" and no word on what stood still. A test of `scripts/inside-t3.sh` had fetched and built T3's real source. The command puts the folder of Node.js in front of its PATH, and on a Mac where Node.js came from its installer a real `git` lies in that folder, ahead of the test's stand-in. The check then stopped only one process group. The build went on in a group of its own and slowed the next part, whose Terminal window gave no prompt in time, and nothing said so.

## What Changes
- `scripts/inside-t3.sh` uses the `git` of the person's own PATH. Everything else still finds Node.js first.
- The tests of that command cannot reach the network, and each start of it has a time limit.
- When a part of the Mac check goes silent, the result names what still ran, with its number, time and command. All of it ends, also what runs in a group of its own.
- A Terminal window of the check that gives no prompt in time fails its point and says so.
- Each question of the check to the app goes over a connection of its own. After a long install it asked on one that macOS had dropped, and the part `tools` failed when it ran alone.

## Capabilities
### Modified Capabilities
- `real-mac-check`: what the result says about a part that hangs, what ends with it, and a window without a prompt.

## Impact
`scripts/lib/inside-t3.mjs`, `scripts/mac-check` and their tests. Nothing changes in the app.
