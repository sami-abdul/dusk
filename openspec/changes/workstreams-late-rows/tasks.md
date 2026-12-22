## 1. Late rows and keyed account stamps

- [x] 1.1 Failing tests: an earlier Workstreams answer that lands between the Disconnect event and the reload puts no rows back; a stored account holds no plain key hash and old stamps are refused once, then read again
- [x] 1.2 Cancel the request that is out on the first Disconnect event
- [x] 1.3 Store the read account as a hash keyed by a per-install secret, with a version prefix, and clear stamps without it on open
- [x] 1.4 Review: stamps name their hash key, the vault key is created if missing, kept rows take the read's account, and a window reads again if no reload follows a Disconnect
