## 1. Never replace the vault key

- [x] 1.1 Failing tests: chmod 600 on the data folder with five sign-ins, the first sync and a rollback; an unreadable key file; a vault with its key missing; two starts at once
- [x] 1.2 Only ENOENT means not there, for the key and the vault
- [x] 1.3 Create the key exclusively, and read the one there on EEXIST
- [x] 1.4 No permission repair on existing folders when writing the key or vault
- [x] 1.5 Review: a vault lock for read, change and write; a key made without hard links; the key on disk checked before a vault is written
