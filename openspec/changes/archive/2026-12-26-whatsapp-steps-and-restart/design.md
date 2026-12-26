## Context

macOS decides about WhatsApp's folder by the program responsible for the read: the app Dusk was started from, or `node` itself under launchd. What a person sees depends on the version:

| macOS | When Dusk reads without permission | How the person allows it |
|---|---|---|
| 15 and 26 | macOS asks, and holds the read until they answer | Allow, or Full Disk Access |
| 27.0 to 27.2 | refused without a question | Full Disk Access |
| 27.3 and later | refused without a question, and the old settings link is no longer supported | Full Disk Access, with **Bypass System Protections**, three OK buttons and the Mac's password |

Sources: Apple's release notes for macOS 27 (161835690, 184660124) and 27.3 (192585326, 194595765), and Apple's support article 149699.

## Goals / Non-Goals

**Goals:**
- A person gets from Connect to their chats by following the steps, on macOS 15 to 27.3, without the word "restart" unless Dusk does it for them.
- Nothing macOS shows can stop the server or its shutdown.

**Non-Goals:**
- Access to WhatsApp's folder alone. Apple says a program without a bundle ID, such as `node`, cannot get it, and nobody has shown that it works for WhatsApp's folder with a terminal. The Mac check asks for it.
- A signed Dusk app for the Mac, which would give macOS one steady name.

## Decisions

- **Full Disk Access for every program.** It is the one way that works for `node` and for a terminal on every version. The panel says plainly that it covers all files and that Dusk opens only WhatsApp's folder for this.
- **The name macOS lists.** The server walks its own parents to the one launchd started. The outermost `.app` in that path is the name and the file to pick. With no app there, the known terminals are read from the environment, for tmux and iTerm, and otherwise it is the program's file name, such as `node`.
- **The settings link.** Apple's header lists `com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles` for macOS 13 and later, and the older one is unsupported from 27.3. Both may land one page too high there, so the step always names the page to press.
- **The held read.** The first open of the file runs off the main thread, once at a time, and every check shares it. After 1.5 seconds the state is "macOS is asking". A refusal that came after a wait means the person pressed Don't Allow, so the timed checks leave the file alone for 30 seconds and cannot bring the question back at once. The person's own check opens it right away.
- **Restart in place.** The server closes in order, then replaces itself with a new copy of the same command through `process.execve`. The process ID, terminal and environment stay, so a service manager sees no exit. Rejected: ending the process and waiting for the service manager, which leaves a terminal with nothing, and a helper process, which would lose the terminal. Node aborts when the replacement fails, so the program and the start file are checked before anything closes.
- **A stop that ends.** Node waits at exit for a file open that macOS holds. After an orderly close, a process that is still alive after three seconds ends itself.
- **What the page remembers.** The step the person is on, in the browser, until Dusk can read. Setup opens the row by itself while one is kept. Never the picked chats: a chat ID is a phone number.
- **Words on the page.** The server sends the state and facts. Only the page knows whether it is open on that Mac, and so whether a button can open System Settings there or the step has to say where to go.
- **One open step.** Only the current step shows its words, drawing and button, and the others are one line each. In setup's card all six steps are in sight that way. Rejected: every step in full, where a person saw two of six and had to scroll to find theirs.
- **Picks go along.** Continue and Enter in setup save chats that are picked and not saved, since the person sees them ticked. Rejected: a note next to Continue, and saving on Skip, which says that nothing here is wanted.
- **Copy first.** The path is copied before System Settings opens, so a person changes windows once with the path ready to paste. Rejected: opening the settings first, which sends them back for the path.
- **Names from strangers.** WhatsApp stores the name a person gave themselves. It shows with a `~`, as in WhatsApp, and never joins two people in Comms, because anyone can call themselves anything.

## Risks / Trade-offs

- Dusk cannot see whether the switch is on. It relies on the person's "It is on", and offers the restart only after 15 seconds of refusals.
- macOS may need the terminal itself to close before it counts the permission. After a restart that did not help, the panel says to quit the terminal and gives the command to start Dusk again.
- The wording for 27.3 comes from Apple's text and published walkthroughs, not from a Mac here.
