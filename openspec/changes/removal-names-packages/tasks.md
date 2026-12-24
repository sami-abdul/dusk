## 1. In Dusk's own folder

- [x] 1.1 The packages of a build, and the pnpm that npm fetches for it, in `.versions/packages`, which stays when old versions are deleted
- [x] 1.2 What pnpm 11 and later fetch from the registry to check the packages, next to them
- [x] 1.3 A copy with packages outside goes on there
- [x] 1.4 The install says what it really puts outside its folder

## 2. Packages outside

- [x] 2.1 The removal names them with their size, and says that it cannot tell who else uses them
- [x] 2.2 A folder that cannot be read does not end a removal, also not for the speech model
- [x] 2.3 `docs/running.md`

## 3. Proof

- [x] 3.1 Tests: nothing is left after a removal, an update keeps the packages, a copy from before goes on outside and says so
- [x] 3.2 The checks of the real commands, on Linux and on a Mac, let nothing of pnpm or npm pass in the home folder
- [x] 3.3 An install, an update and a removal on a clean computer without pnpm, and the home folder after it
- [ ] 3.4 The same with an own pnpm 10, 11 and 12
