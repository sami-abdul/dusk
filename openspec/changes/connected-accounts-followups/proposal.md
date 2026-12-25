## Why

A person with many tools connected waits for the slowest one. A sync reads every account together and shows nothing until all have answered or run out of time, and with no window open T3's own asks wait with it. One odd item can fail a whole account, a read that stopped halfway can count as complete, and a restart forgets how long an account has been failing.

## What Changes

- Each account is read on its own: one read at a time, its own time limit, its own waiting time when the service asks for one. Its items show as soon as it answers. T3's asks and alerts never wait for an account.
- An account's items come within seconds of connecting it, not at the next round.
- An item that cannot be used is skipped and counted in Health. What was stored for it stays. Pages already read are kept when a later page fails.
- A read that is not whole closes nothing, says so in Health, and raises an alert when it lasts 15 minutes. The 15 minutes keep counting over a restart.
- Slack asks for a thread once per reading window, a mention in a channel gets its turn next to busy direct chats, a failed history read goes on where it stopped, and group direct messages are read when the sign-in allows it.
- Workstreams shows what Linear and Plane could give. A project the person is not in, one that fails or one odd issue costs no other.
- Workstreams reads each tool on its own. The page opens with what is there, names a tool that is still being read, and shows its work when it comes.
- Cards of Jira and GitLab that a person closed stay closed when the account is disconnected, when another site is connected and back, and when a GitLab to-do has no link. Two GitLab projects whose paths differ only in letter case keep separate cards.
- A change to an item goes out only with the account that read it.
- All due alerts are checked with one read of T3, and an alert whose check failed is tried again on the next pass.
- An old doubled Linear alert closes after an upgrade.
- When the saved sign-ins cannot be opened, the person reads what is wrong and what to do.

## Capabilities

### New Capabilities
- `connected-accounts`: how the accounts a person connects are read, filed and reported, each on its own.

### Modified Capabilities

## Impact

- `server/src/collectors/trackers.ts`, `server/src/linked-accounts/`, `server/src/sync.ts`, `server/src/db.ts`, `server/src/connectors/`, `server/src/adapters/gh-api.ts`, `server/src/workstreams/`, the alert check in `server/src/collectors/t3.ts`, and tests.
- Fake services for the tests, and one run with eight services at once: three slow, one refusing.
- No change to the screens' layout. New words appear in Health, in alerts, in Settings and above the list of Workstreams.
