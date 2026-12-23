## 1. Measure first

- [ ] 1.1 Script that builds the made-up large inbox, a stand-in T3 and a month of use
- [ ] 1.2 Numbers for the server and the page before any fix, in the table in `design.md`

## 2. Quiet server

- [ ] 2.1 No full state built when nobody listens, one text shared by all pages, and a limit on what waits for a slow page
- [ ] 2.2 No repeated reads and writes of rows that did not change
- [ ] 2.3 Fewer starts of the history reader, and no second evaluation of answers that did not change

## 3. Small updates

- [ ] 3.1 A page gets the full state once, then only what changed
- [ ] 3.2 Files, answers and updates are compressed

## 4. Quick page

- [ ] 4.1 Lists draw what is on the screen and redraw only what changed
- [ ] 4.2 Typing redraws the reply box, not the card

## 5. Growth

- [ ] 5.1 Limits for rows, logs, media and backups that had none

## 6. Keep it so

- [ ] 6.1 A test that fails when a sync or an update does much more work
- [ ] 6.2 Numbers after, in the same table
