## Context

T3 sends its projects in the same message as its thread list (`orchestration.subscribeShell`), and news of each one after that. The app has dropped them until now. T3 starts a thread with `orchestration.launchThread`, over the connection the app already uses for replies and with the same permission. T3 0.1.17 and 0.1.18 agree on both.

Two real servers, one of each version, were asked before anything was built. A start answers in about a tenth of a second. The same command sent again, twice at once, after the first turn or after a broken line gives the same thread and one first message. A branch that is not there, a new branch that exists, a plan nobody has and a project nobody has are refused, and no thread stays behind. A worktree from a remote that cannot be reached, or in a repository without a commit, is taken, and the first run of the thread then fails, as after a start in T3 itself.

## Decisions

**One route, `POST /api/threads/start`, with a machine.** With `environmentId` the start goes to that machine over its connection. Without it the route does what it did. Rejected: a second route, because the page would have to know which way a machine takes.

**The projects come from the connection wherever there is one that may write.** The history reader's list stands in only for this computer, while its T3 is not in Connections, refuses the app or may only be read. While T3 is only closed, its own list stays and the window says that it does not answer, because the `t3` command needs a running T3 as well. Rejected: joining both lists, because the same project would stand there twice.

**Three IDs from one press.** The page gives each press an ID and keeps it until the answer is known. The server makes the command, the message and the thread ID from it, the machine, the project and the words, as it does for a reply. T3 answers a known command with the thread it made for it. So the second press sends the same command, and no look at T3 is needed before it. Rejected: asking the person to look in T3 first, because T3 already answers that question. A second page that asks for a start while it is on its way waits for the same answer.

**A start is over once T3 refused it.** The window says why, in words that name what the person picked, and the next press gets an ID of its own. The ID stays only while nobody knows the outcome: for "Try again", and after "Change the message" as long as nothing is changed. Rejected: keeping it after a refusal, because T3 might answer the new try with the old refusal.

**T3's own defaults.** Right before a start the server reads the machine's settings: how much an agent may do without asking, and the plan when the person kept T3's choice, which the page sends as no plan. Until then the window shows the plan T3 would take by what it said last. Rejected: fixed values, because an agent would then get more or less freedom than the person chose in T3.

**A worktree when T3 is set to make one.** The box is ticked as T3 is set for that project. Rejected: always the project's folder, because two agents would then write into one folder on a machine whose T3 keeps them apart. When no branch is named, the server asks T3 for the one the project is on and starts from its name, as T3's own window does. From `HEAD` T3 would leave out what is new at the remote.

**The folder of a project stays on the server.** The page gets the ID, the title and the plan. Rejected: sending the folder as T3 does, because it names the person's home.

**No project is picked for the person, unless there is no question.** An empty window begins with the project of the last start in this browser, or with the only one there is. With several it asks. A picked project stays with the words typed for it, also when T3 drops it. Rejected: the first project of the list, as before, because an agent in the wrong project is worse than one more press.

**The two ways of a computer without a connection.** The `t3` command knows no ID, so after a lost answer the window still asks the person to look in T3 there, and offers "It is there" and one more try. Rejected: hiding this way, because the operator's own computers start threads through it while T3 is not connected.

**A press that changes its way.** A computer can lose its pairing after a start whose answer got lost, and the same press then goes through the `t3` command. So the server looks up its own note of the start over the connection first. When T3 had confirmed it, the page gets that thread. Otherwise the person looks in T3, and their word lets the command run. Rejected: a new ID in the window once the way changes, because a second agent would work on the same words without anybody having asked for it.

**Text of the old window stays.** The title, the message, the project and the branches typed before the update are still there after it. The plan picked for them is T3's own choice again. A launch whose outcome the old window did not know stays open here too, and asks the person to look in T3 before it goes out again through the `t3` command.

## Risks

- A start runs an agent on somebody's machine. The route sits behind the same sign-in and origin checks as every other write, checks the project against the machine's own list, and leaves projects out that the exclusion list names.
- A press can make a second thread when it ran the `t3` command on the person's word, that answer got lost as well, and it then goes out unchanged over a pairing that came back meanwhile. T3 knows nothing of the command's press.
- T3 may start the thread and fail on the first message. The same command picks up where it stopped, so the window keeps the ID until T3 confirms.
- A project can set where its threads work in a `t3.json` in its folder. T3 does not send that, so the box then shows what T3 itself is set to.
- The room of a plan is read for the plan as a whole, so the window does not say that one model of it is used up. T3 says so when the thread runs.
