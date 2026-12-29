## Why
On Node.js 24.0 to 24.6 nobody could turn notifications on. The statement that stores a browser counted its values with numbers, which Node.js takes only since 24.7, and the README allows every version from 24.0. The daily check with the oldest Node.js has been red for it. The same check was red in a folder with a space in its name, because two patterns in a test did not know the double quotes that a command has there.

## What Changes
- The statement names its values. What it stores and gives back stays the same.
- A test looks through the code for a numbered value, since the tests of each push run on a newer Node.js.
- The two patterns know the double quotes.
- One test no longer starts the stand-in for T3's history as a program, which warns on Node.js 24.0.

## Capabilities
### Modified Capabilities
- `portable-setup`: every Node.js that the README allows can do everything, notifications too.

## Impact
`server/src/db.ts` and three test files. Nothing changes on Node.js 24.7 and newer.
