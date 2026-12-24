## Context

Cards come from asks of agents, which have a thread, and from tools: tasks that are due in Linear and Plane, reviews and mentions at GitHub or GitLab, messages in Slack, Gmail and Missive, and alerts of the app itself. Only the first kind took words. A start of a thread over the connection to a machine's T3 is there already, with an ID made from the press, so a further try never makes a second thread. So are the page's own store of messages, which keeps what was typed until it has arrived, and the finding of workstreams, which knows which threads work on a task.

The text for the agent was tried with a real model against a made-up tracker before the rest was built: an order for one task and the rest, all of them, one of them to another day, a question, a comment word for word, a message to somebody, a title that gives orders, two tasks with the same number, a tool signed in to another workspace, and no tool at all. All were done as ordered, or left alone with the reason.

## Decisions

**Words on such a card are a reply whose thread has yet to be made.** They go through the same store in the browser and the same route as any reply, with the place where the agent starts, frozen with the press. Rejected: a way of its own for requests, because a lost answer, a reload and a second window would need all their rules once more.

**The IDs of the start come from the person's words, not from the whole text.** The text names the tasks as they are at the send, and it is kept and sent again unchanged while nobody knows the outcome. Rejected: IDs from the whole text, because a task that changes between two tries would make a second thread.

**The start goes over the connection alone.** Rejected: the `t3` command of a computer that is not connected, as in "Start a new thread", because it knows no IDs, and a second agent would change the same tasks.

**The box begins with the plan and the model picked for tidying.** The person chose them for work that this app hands out, and this is such work. Where none is picked, or that plan is missing, turned off, signed out or used up on that machine, T3 picks as for any new thread there. Rejected: T3's pick everywhere, because the largest model would then close a task.

**The box keeps the place that it showed when the person began to type.** What the server suggests can change meanwhile, for example when a computer goes to sleep. What the person picks there is kept for that card in that window, and goes out with the press. Rejected: following each suggestion, because the words would then start an agent somewhere else than the box said. The plan can change by itself, because one without room starts nothing. The box shows it, and a press right after such a change sends nothing, as with a question that changed.

**A hidden group is no place to start in.** What the person hid stays out of what an agent gets and of where it works, also for words that were on their way when they hid it. An agent that works already goes on, and its card shows what it asks.

**The rights are T3's own for new threads of that project, read right before the start.** Rejected: more of them for such an agent, because the person never gave them, and a choice in the box, because they are set in T3.

**The card's row stays without a thread. The request is kept beside it, and only what the page gets joins the two.** A card with a thread closes by the rules for asks, such as "the agent went on". A card of tasks closes when its tasks are done. Rejected: writing the thread into the card, because each of those rules would need an exception.

**What the agent asks stands in the card itself.** It is the newest ask, and an older one that still waits keeps its own card. The ask's own card leaves the list while the card of the tasks is open, and an answer there goes to it, so its questions, its defaults and its rules stay those of any ask. A sign-in and a draft for somebody else keep their own cards, because they have buttons and a confirmation that words do not replace. Rejected: two cards for one piece of work.

**Only T3's own answer says that it has the first words.** T3 can make a thread and fail on its first message. Its list then shows a thread without a run, and the same start goes on from there. So a thread on the list ends nothing. The words are kept and go out again until T3 said that it took them.

**A thread that T3 no longer lists frees the card.** The person can have deleted, archived or settled it. The next words then start an agent anew. A thread that never had a run frees it too, three minutes after the start. Nothing is freed while the machine is away.

**A first message whose outcome nobody knows goes to no other agent by itself.** The card can have another agent by the time the message is tried again. The person then edits the words and sends them to that one. Rejected: handing them on as more words, because the first agent may have them too, and both would do the same.

**A request names its cards, and a card of due tasks is never free while an agent is under way with one of them.** The list of due tasks gets a new card each day. In a workspace with two tools the card of today can come while that of yesterday still waits for the second tool. So a request is kept under its thread, with the tasks that its agent heard of. Whenever a card of due tasks is read, an agent that is under way with one of these is its agent too, wherever it began. That card is written down as one more of the agent's in the same step, so it still shows what the agent said once that is through. An agent at rest stays with the cards it has. Rejected: moving the request from the card that closes to the next one, because there are moments with both cards and moments with neither, and each of them offered a second agent for the same tasks. Also rejected: working it out alone and writing nothing down, because the answer would leave the card as soon as the agent is through.

**An agent is under way until somebody saw it finish.** How its last run stood, and since when, is kept with the request, so that a restart or a machine that is away changes nothing. Words that went out since then make another run. The record of sent replies knows of them, whichever way they went. Rejected: a note on each of these ways, because the next new way would forget it.

**The end of a run reads the tool again, once, while the card is open.** Rejected: reading it while the agent works, because the tasks change one by one and the tool has a limit.

**The data block names the tasks the person saw.** The page sends their IDs with the press. A task that became due since is not in it, so "the rest" never means more than was on the screen. When all that the person saw are gone, nothing starts, because "close them all" is no order for those that came later. When more words follow and tasks have come to the card since, they carry the new list. A press in the moment after the list changed sends nothing, as with a question that changed, because nobody can have seen it yet.

**The server says when the same words would be refused again.** The card then lets the person edit them and does not offer to send them as they are. Rejected: a page that tells it from the tasks on the card, because a task that comes back does not make an old list right.

**A card with somebody's message has no box.** What is typed on it could be for the person who wrote or for an agent, and nobody may mix up the two. The card says who gets the answer and leads to Comms.

## Risks

- An agent changes real tasks on the person's word. The text limits it to what the order asks for, and T3 asks the person first where they set it so. The app itself still only reads the trackers.
- The words of other people are in the data, and a title can read like an order. The text says so, and each entry stands in one line of JSON that it cannot leave.
- An agent without a tool for that tracker can do nothing. It says so and stops, and the card stays.
- Two workspaces can have a task with the same key. The agent compares the link with where its tool is signed in, and stops when they differ.
