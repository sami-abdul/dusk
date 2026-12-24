## Context

T3 sends its projects in the same message as its thread list (`orchestration.subscribeShell`), and news of each one after that. The app has dropped them until now. T3 starts a thread with `orchestration.launchThread`, over the connection the app already uses for replies and with the same permission. T3 0.1.17 and 0.1.18 agree on both.

## Decisions

**One route, `POST /api/threads/start`, with a machine.** With `environmentId` the start goes to that machine over its connection. Without it the route does what it did. Rejected: a second route, because the page would have to know which way a machine takes.

**The projects come from the connection wherever there is one that may write.** The history reader's list stands in only for a computer whose T3 is not connected. Rejected: joining both lists, because the same project would stand there twice.

**Three IDs from one press.** The page gives each press an ID and keeps it until the answer is known. The server makes the command, the message and the thread ID from it, the machine, the project and the words, as it does for a reply. T3 answers a known command with the thread it made for it. So the second press sends the same command, and no look at T3 is needed before it. Rejected: asking the person to look in T3 first, because T3 already answers that question.

**T3's own defaults.** Right before a start the server reads the machine's settings: how much an agent may do without asking, and the plan when the person kept T3's choice. Rejected: fixed values, because an agent would then get more or less freedom than the person chose in T3.

**A worktree when T3 is set to make one.** The box is ticked as T3 is set for that project. Rejected: always the project's folder, because two agents would then write into one folder on a machine whose T3 keeps them apart.

**The folder of a project stays on the server.** The page gets the ID, the title and the plan. Rejected: sending the folder as T3 does, because it names the person's home.

## Risks

- A start runs an agent on somebody's machine. The route sits behind the same sign-in and origin checks as every other write, checks the project against the machine's own list, and leaves projects out that the exclusion list names.
- T3 may start the thread and fail on the first message. The same command picks up where it stopped, so the window keeps the ID until T3 confirms.
