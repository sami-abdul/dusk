## Why

The tests use a stand-in T3 that allows more than the real one. Four faults passed every test and were found by a person on their own computer. Nobody could check a change against two real, linked T3 servers without building the setup by hand.

## What Changes

- A script starts two real T3 servers in containers, "Laptop" and "Studio", links them the way T3 links machines, and runs a Dusk built from any commit or folder next to "Laptop".
- Each machine has three addresses: local network, Tailscale and T3 Connect. Each can be cut alone, and a machine can go offline and come back.
- A scripted agent fills both with made-up threads. T3 runs it like any agent, so runs, approvals, questions and failures are T3's own.
- A check uses Dusk against the rig as a person does and says for each point whether it holds, on both T3 versions. It runs on GitHub's machines: `node scripts/t3-check/run.mjs` for any commit, and every night for a new `main`. No merge waits for it.
- `node scripts/t3-check/check.mjs` does the same on a person's computer. Without a T3 program it says so in one line and passes.
- The stand-in in `t3-host.test.ts` refuses what the real server refuses.

## Capabilities

### New Capabilities
- `real-t3-rig`: Dusk is checked against real, linked T3 servers.

### Modified Capabilities
- `command-inbox`: which threads of T3 are the person's.

## Impact

- New files under `scripts/t3-rig/` and `scripts/t3-check/`, the workflow `.github/workflows/t3.yml`, `server/src/__tests__/t3-host.test.ts`, and small fixes where the stricter stand-in shows a fault.
- T3's program is not in the repository or in an image. The rig mounts the file named by a setting, read-only.
