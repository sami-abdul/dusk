## 1. Restart

- [x] 1.1 `GET` and `POST /api/restart`: boot ID, whether Dusk can restart itself, the command to start it by hand, and the restart in place
- [x] 1.2 Check the program and the start file first, and refuse with what to run when one is gone
- [x] 1.3 End the process after an orderly close when a held file keeps it alive
- [x] 1.4 The page: restarting, back again, and not back with the command, with nothing on it lost
- [x] 1.5 The setup message about the next restart gets the button

## 2. Login service

- [x] 2.1 `keep-running.sh` waits for launchd to let go, treats an answer of "in progress" or "gone" as such, and tries to load again for 30 seconds
- [x] 2.2 A test with a launchd that lets go late, and one that never does
- [x] 2.3 `install` says that a copy in a terminal has to stop before the service can run

## 3. WhatsApp on the server

- [x] 3.1 The first open off the main thread, shared, with the "asking" state and the pause after Don't Allow
- [x] 3.2 The program's name and path as macOS lists them, the macOS version, and the newer settings link
- [x] 3.3 States for busy and for a WhatsApp that nobody signed in to

## 4. WhatsApp on the page

- [x] 4.1 Step cards with the drawing, the current step and one action each
- [x] 4.2 Checks every 3 seconds, on focus and on return, moving on by itself and keeping unsaved picks
- [x] 4.3 Restart Dusk after 15 seconds of refusals, and what to do when that did not help
- [x] 4.4 One next step for every other state, and the setup row's own state while it is unfinished
- [x] 4.5 The chat list: select all, search, select all in a search, clear, thousands of chats

## 5. Checks

- [x] 5.1 Setup and Settings at 1440x900, 1100x760 and 390x844, light and dark, keyboard only, with slow and failing answers
- [x] 5.2 Restart for real in a terminal and under systemd
- [x] 5.3 The prompt for a check on a real Mac
