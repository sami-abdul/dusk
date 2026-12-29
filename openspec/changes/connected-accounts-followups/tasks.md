## 1. Fake services

- [x] 1.1 Fakes that behave like the real services: pages, limits, slow answers, 429 with a waiting time, 401 in the middle of a read, half an answer
- [ ] 1.2 Each open case as a failing test before its fix

## 2. Each account on its own

- [x] 2.1 One reading line per account: one read at a time, own time limit, filed as soon as it answers
- [x] 2.2 T3's asks and alerts never wait for an account, also with no window open
- [x] 2.3 A connected tool is read at once
- [x] 2.4 The start of a failure and of an incomplete read survives a restart

## 3. Readers

- [x] 3.1 Linear, Plane, GitHub, GitLab and Jira: bad items skipped and counted, pages kept, incomplete reads close nothing and say so
- [x] 3.2 GitHub CLI reads never overlap
- [x] 3.3 GitLab to-dos without a link, and paths that differ only in letter case
- [x] 3.4 Closed cards stay closed over a disconnect and a change of site
- [x] 3.5 Every change to a tracker item checks the account that read it
- [x] 3.6 Each service's waiting time is kept, also over a restart, and Plane is asked at a pace its limit allows
- [ ] 3.7 A sign-in that runs out during a read is renewed instead of asked for again
- [x] 3.8 Workstreams shows every item Linear and Plane could give: one bad project or issue costs no other, and projects of others are left out
- [x] 3.9 Workstreams reads each tool on its own: a slow or failing one holds up no other, a long list of Linear comes with every open issue, and the reads stay within what each tool allows

## 4. Messages

- [ ] 4.1 Slack: one ask per thread and window, a turn for channel mentions, history resumed, group direct messages. After the same Slack or mail account is connected again, what waited there stays until its conversation was read
- [x] 4.2 Missive and Outlook: one bad conversation or message never fails the account

## 5. Alerts and errors

- [ ] 5.1 One read checks all due alerts, and a failed check is tried again on the next pass
- [x] ~~5.2 The old doubled Linear alert closes after an upgrade~~ Struck: it concerned only copies from before 22 December, and such an alert can be closed by hand
- [x] 5.3 Plain words when the saved keys and sign-ins cannot be opened: every tool stays listed, what needs none of them goes on, and there is a way back
- [x] 5.4 Check the Plane mark once the logos are merged: #109 draws Plane's own mark, light and dark

## 6. The whole thing

- [ ] 6.1 Eight services at once, three slow and one refusing, against a real T3 and on the screen
