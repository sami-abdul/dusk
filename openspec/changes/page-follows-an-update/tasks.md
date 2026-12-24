## 1. The server says why it stops

- [ ] 1.1 `LivePages.close` sends a last event to every open page when the update command stops the server
- [ ] 1.2 The server knows that from what the update command writes in `.versions`, and only while that command runs

## 2. The page says that Dusk is being updated

- [ ] 2.1 The line on top, for three minutes at most, without a command, on Dusk's own computer and on every other device
- [ ] 2.2 The reason of a request that fails, and the page that a browser keeps for a stopped Dusk

## 3. The page takes the version that runs

- [ ] 3.1 The page compares its own files with the ones Dusk gives out, each time Dusk is back
- [ ] 3.2 It loads itself anew when nobody is in the middle of something, once for each version
- [ ] 3.3 Until then the line on top says so, with a button
- [ ] 3.4 It comes back to the same place and says which version runs

## 4. Words

- [ ] 4.1 The update command, `docs/running.md` and `DESIGN.md`

## 5. Proof

- [ ] 5.1 Tests that fail without each of these
- [ ] 5.2 A real update and a real way back with an open page in a browser, with pictures: nothing typed, a reply half typed, a phone, dark, keyboard only
