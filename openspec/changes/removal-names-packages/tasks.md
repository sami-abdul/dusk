## 1. In Dusk's own folder

- [ ] 1.1 The packages of a build, and the pnpm that npm fetches for it, in `.versions/packages`, which stays when old versions are deleted
- [ ] 1.2 A copy with packages outside goes on there
- [ ] 1.3 The install says what it really puts outside its folder

## 2. Packages outside

- [ ] 2.1 The removal names them with their size, and says that it cannot tell who else uses them
- [ ] 2.2 A folder that cannot be read does not end a removal, also not for the speech model
- [ ] 2.3 `docs/running.md`

## 3. Proof

- [ ] 3.1 Tests: nothing is left after a removal, an update keeps the packages, a copy from before goes on outside and says so
- [ ] 3.2 The checks of the real commands, on Linux and on a Mac, let nothing of pnpm or npm pass in the home folder
- [ ] 3.3 An install, an update and a removal on a clean computer without pnpm, and the home folder after it
