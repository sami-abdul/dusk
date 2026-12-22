## Why

After `chmod -R 600` on the data folder, the connectors folder could not be entered, so the checks for the master key and the vault answered "not there". The first tracker read after PR 56 then made the folder enterable again and wrote a new master key over the original, and every saved sign-in was lost for good.

## What Changes

- Only ENOENT counts as "not there" for the master key and the vault file. Any other error leaves them unknown: nothing is created or written, and the tracker account stamp uses its stand-in key and asks for the vault key again.
- The master key is created only by linking a temporary file into place, which fails instead of replacing a key that is there, also when two starts race. A start that finds one there uses it.
- Writing the key or vault never gives an existing folder access it lacks; it only removes group and other bits.
- A sign-in save settles the key before reading the vault, so a key made by another start keeps that start's sign-in.

## Impact

- `server/src/connectors/token-store.ts`.
