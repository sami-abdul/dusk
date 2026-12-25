## 1. Measure first

- [x] 1.1 Script that builds the made-up large inbox, a stand-in T3 and a month of use
- [x] 1.2 Numbers for the server and the page before any fix, in the table in `design.md`

## 2. Quiet server

- [x] 2.1 No full state built when nobody listens, one text shared by all pages, and a limit on what waits for a slow page
- [x] 2.2 No repeated reads and writes of rows that did not change
- [x] 2.3 Fewer starts of the history reader
- [ ] 2.4 Answers of T3 that did not change are not evaluated a second time
- [x] 2.5 Questions of one moment share a start of the history reader
- [x] 2.6 T3 itself says when to read an open conversation again
- [x] 2.7 T3 itself says when to look for asks
- [x] 2.8 A start of the history reader that ran out of time is followed by two smaller ones, not by one for each question
- [x] 2.9 Of a thread T3 wrote to, only what T3 wrote is read, not the whole thread
- [x] 2.10 What was known a moment ago is not asked again

## 3. Small updates

- [x] 3.1 A page gets the full state once, then only what changed
- [x] 3.2 Files and long answers are compressed

## 4. Quick page

- [ ] 4.1 Lists draw what is on the screen and redraw only what changed
- [ ] 4.2 Typing redraws the reply box, not the card

## 5. Growth

- [ ] 5.1 Limits for rows, logs, media and backups that had none

## 6. Keep it so

- [x] 6.1 A test that fails when a sync or the full state does much more work
- [ ] 6.2 Numbers after, in the same table
