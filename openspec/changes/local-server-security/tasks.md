## 1. Access token

- [x] 1.1 Failing test: with a token set, a request without it runs only the open routes, for every registered route and for the method each was opened for
- [x] 1.2 Decide the open routes and the sign-in callback from the matched route

## 2. Tidying can only answer

- [x] 2.1 Failing tests: the options each program is started with, the empty folder, a provider of the person's own in Codex, and a program too old for the options
- [x] 2.2 Start Claude Code and Codex without tools, tool servers, plugins, hooks and saved sessions
- [x] 2.3 Pass on where Codex keeps its sign-in and sends its requests, and refuse a provider of the person's own
- [x] 2.4 Failing tests and fix: name the program's folder only when T3's settings do, and word for word, as T3 starts it
- [x] 2.5 Say so in plain words when a company sets the tools of Claude Code, since no run can switch those off
- [x] 2.6 Proof with both real programs against made-up models: nothing started, nothing sent, nothing saved, with a folder named in T3 and without one

## 3. Private on a tailnet

- [x] 3.1 Failing tests: without a token, no closed route runs for a colleague, a guest, a tagged device, Funnel, another proxy, a made-up login or an unknown device
- [x] 3.2 Failing tests: this computer, the owner's devices and the people named in `tailscaleUsers` get in with nothing else to do
- [x] 3.3 Ask Tailscale whose device a request came from, and keep the answer long enough that a slow answer locks nobody out
- [x] 3.4 The page for somebody who is not let in, looked at in a browser at three sizes, light and dark
- [x] 3.5 Proof with the real Tailscale Serve on a closed test network
- [x] 3.6 README
- [x] 3.7 Failing tests: alerts for a browser from before, a person who is not let in any more, a phone that left, a changed token, the owner's own browsers and a browser that opens the page again
- [x] 3.8 Ask the rule in front of the API again before every alert, and give the subscription again when the page is let in
- [x] 3.9 Failing tests and fix: try again when the subscription could not be given, say so in Settings when that does not help, and replace a subscription made for an older key

## 4. Only Dusk's own page

- [x] 4.1 Failing tests: a frame on another site, and every API route asked by a page of another site, of another port of this computer and of no site at all
- [x] 4.2 Tell the browser with every answer that no other site may show or load it, and refuse what a page of the same site sends as well
- [x] 4.3 Proof in Chrome: frames, forms, pictures, scripts, streams and windows, from another site and from another port

## 5. Texts from outside

- [x] 5.1 Failing tests: messages whose marks stand thousands deep, a whole log, marks that never close, and an Inbox whose drawing fails
- [x] 5.2 Keep an error inside its message, and show a text that is too much for Markdown as it was written
- [x] 5.3 Proof in Chrome with a made-up inbox full of long messages
- [x] 5.4 Failing tests: each rule that reads a text from outside, with texts made of one of 33 pieces again and again, and messages of several megabytes in T3 here, on a linked machine, in WhatsApp, in a linked account and in the notes
- [x] 5.5 Shorten a text once, where it comes in, and read the rest without going back over it
- [x] 5.6 Failing tests and fix: a thread with a hundred open questions, and long mails after questions of the person's own, counted in the characters that are read
- [x] 5.7 Failing test and fix: an alert of a very long question is small enough to be delivered
- [x] 5.8 Try every pattern that a text from outside meets with a text made for it, repair the ones that go over it again, and put the slowest into the tests
- [x] 5.9 Failing tests and fix: count the work of reading a text as Markdown, and show one that takes too much of it as it was written
- [x] 5.10 Failing test and fix: a card that cannot be drawn leaves the list in use, on a phone too
- [ ] 5.11 Proof in Chrome with a made-up inbox: ordinary long messages, one that takes too long, and a card that fails, wide and on a phone

## 6. Broken values

- [x] 6.1 Failing tests and fix: one date or number that cannot be read, in WhatsApp's file and in the note on a shared mailbox
- [x] 6.2 Failing tests and fix: one T3 thread that cannot be read, on this computer and on a linked machine
