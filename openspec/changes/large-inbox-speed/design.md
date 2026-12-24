# Large inbox speed: design

## How it is measured

`node scripts/measure-speed.mjs` builds a made-up Dusk and measures it: 5,000 threads in one stand-in T3 whose list is 13.5 MB, a history database of 741 MB, 1,500 vault files, and Dusk's own database after a month of use, with 100 open cards. The server runs in its own process with its own settings, and the page runs in a real Chrome. Nothing reads a real T3.

- Processor time comes from the system's own count for the server and for the programs it starts, as a share of one core. It does not depend on what else the computer does. Times on the page do, so they were taken when the computer was calm and are the middle of several presses.
- "Agents at work" means three threads that write ten times a second, a tool call each second, and a finished turn every ten seconds.
- `--profile` finds causes. It makes the server itself slower, so its runs are not in the table.

## Numbers

| | Target | Before | Quiet server |
|---|---|---|---|
| **Nobody looks, T3 quiet**, share of one core | under 1% | 5.9% | 4.2% |
| of that the server, and the programs it starts | | 4.5% and 1.4% | 2.5% and 1.8% |
| Nobody looks, agents at work | | 29.7% | 32.0% |
| **One page open, T3 quiet** | | 9.2% | 13.2% |
| One page open, agents at work | | 131% | 94% |
| of that the server | | 52% | 16% |
| Sent to that page each second | | 17,260 KB | 2,894 KB |
| Full states built in that time | | 6 a second | 1 a second |
| Building the full state | | 46 ms | 25 ms |
| One pass of the timer | | 1,191 ms | 647 ms |
| **Memory** after a day of updates with a page asleep | under 300 MB | 4,002 MB | |
| Memory, nobody looks | under 300 MB | 399 MB | 388 MB |
| **First screen**, laptop | under 1 s | 0.94 s | |
| First screen, phone over a slow link | | 8.1 s | |
| Loaded for the first screen | | 4,804 KB | |
| **Open a card**, middle and slowest | under 100 ms | 18 and 136 ms | |
| Next card | under 100 ms | 109 and 147 ms | |
| Switch screens | under 100 ms | 123 and 205 ms | |
| A letter in the reply box | under 100 ms | 41 and 102 ms | |
| Answer a card: box empty, card closed | under 100 ms | 72 and 1,548 ms | |
| The same with agents at work | under 100 ms | 1,243 and 2,247 ms | |
| Dusk's database after a month | | 19.8 MB | |

Empty cells are filled when the last step is measured.

The page's own files are 2,175 KB. A browser now loads them as 584 KB, or 670 KB when it reads only gzip.

## What the numbers say

**The 3.5 GB peak is a page that stopped reading.** Each change sent the full state, 2.9 MB, to every page. A sleeping phone or a closed laptop lid keeps its connection open and reads nothing, so the server kept every one of those texts for it. In a day of updates that reached 4 GB. After that page left, the server used 46 MB of memory again. Nothing else grew.

**The history reader is the largest cost.** T3's own database may only be read through T3's history program, which starts anew for each question: about 80 ms of processor time to start, and more to check each text it prints for secrets. One full read takes 32 starts and about 11 s of processor time. Eight of them read the messages of all listed threads and take 6 s.

**The state was built for nobody.** Each pass built it, and read and parsed every card and chat for it, also with no page open.

## Decisions

1. **One place sends to pages.** `LivePages` holds one state as text for all pages, builds it only when a page is there, at most once a second, and hands a slow page the next state only when it took the last one. A page that takes nothing for a minute is let go. It connects again by itself when it wakes, and gets the state of that moment.
2. **Rows are kept while they do not change.** Cards and chats are parsed once and handed out frozen until a trigger or another process says the row changed. A trigger sees every write, so a new function that writes cannot forget to say so.
3. **A pass writes only what differs.** Threads, chats and settings that are as they were are not written again.
4. **T3's own numbers say what to read again.** T3 numbers every change of a thread and writes its messages, steps and runs in the same transaction. Its programs 0.1.17 and 0.1.18 were read for this. The list of threads now carries each thread's last number, looked up the way T3 looks it up, and a thread whose number and place in the inbox are the same keeps the rows read before. Only rows read after the list are kept under its numbers. T3 can change rows without a number when it updates its own tables. The list therefore carries the number of T3's last such update too, a new one reads everything, and so does Sync and every hour. That hour counts from the oldest thread kept, for all of them and for the answers they go with, so no thread grows too old by itself in the middle of a quiet hour. A T3 without these numbers is read as before.
5. **T3's files say when nothing was written.** While they are as they were, kept answers last an hour and not five minutes, and no reader starts to ask. SQLite writes a change to the file a moment before readers see it, so this counts only when T3's last write was two seconds old at the read.
6. **A read that worked is also the check of the reader.** A program every 15 seconds, only to ask whether the reader starts, takes half a percent of a core. A sync that read T3 now counts as that check for five minutes. Any read that fails ends this at once, and so does an ask that waits for the reader. From the moment a check fails, kept answers file no card, so the cards stay with the paired link until the reader reads again.
7. **SQLite is told where to begin.** T3 keeps no statistics about its tables. Without them SQLite answered "which threads wait for an answer" from every step of every thread, two seconds of processor time in each pass on a T3 with months of use. The query now goes thread by thread. The made-up inbox had statistics, which hid this, and has none any more.
8. **The guard counts work.** `large-inbox.test.ts` counts history reads, queries, rows, letters parsed and files read for a pass and for the full state, on a made-up inbox. Time depends on what else the computer does. Counts do not.
9. **Compressed once, at build time.** The build writes a compressed copy beside each file of the page, and the server passes it on. Long answers are compressed when they leave this computer, which is told by the address and by the header Tailscale's proxy adds. A page on the same computer reads them sooner as they are.
10. **A page names the state it has.** Every state has a name, the server's start and a number. The page sends that name when it connects and with each request, and the server answers with the rows and fields that changed since. For each row and field the server notes the number of the state that last changed it. It finds that out by comparing each state with the one before, so nothing that writes can forget to say so. A page is led on from whichever state it has. That matters because a proxy such as Tailscale's takes updates for a phone that sleeps, and the last state that was sent is not the last one the phone read. What did not change is the same object in the server's last state and in the page's, which makes the comparison cheap and lets the page skip rows that stayed. The server forgets everything after four hours without a page. Of the rows that went it remembers the last 500 of each list, and a page from before those gets that list whole. A page from before an update of Dusk names nothing and gets whole states.
11. **A page loads the state before it opens the stream.** It does so at its first opening and each time it comes back. An answer is compressed on its way to another device and the stream is not, and both at once sent a phone the whole state twice. The stream waits as long as more of an answer comes, however slow the network, and three seconds for one that does not begin. After an error the page connects again itself, because the browser would name the state of the first connection.
12. **Questions of one moment share a start.** The reader takes one SELECT for each start, and a start costs more than most of what it is asked. The questions that do not wait for each other now go out as one SELECT, in which each row says which question it answers. Each question keeps its own limit of rows and gets the answer it would get alone. A pass while agents work takes 4 starts where it took 10 to 13, and an open conversation takes 1 where it took 5. When the start for several fails, each question goes alone, and questions like these do for a minute, longer each time they fail again and an hour at most. A question that some T3 cannot answer then costs no more than before and takes no others with it, and one busy moment costs a minute. A pass that waited two seconds or more after the list of threads, such as for an account, asks once more which threads were settled since. A reader that stays open would spare the starts altogether. The one there is answers one question and ends, and T3's database is read in no other way.
13. **An open conversation is read again when T3 says it changed.** A page asks for the conversation of an open card every 2.5 seconds while its agent works, and once more whenever T3 wrote anything at all. Each time started the reader, also when another thread had moved. This computer's T3 tells Dusk over the paired link what it wrote in which thread. On a real T3 0.1.18 none of these words came before the row they tell of could be read, and all came within a tenth of a second after it. So Dusk gives a thread another number with each word that its conversation may show: a message, a run, a request, a new title, and everything it does not know. Tool calls and T3's own bookkeeping do not count. A conversation is read once for each number, and a page that asks again gets the same answer, for 30 seconds at most. Pages hear which conversations changed, the first time at once and then every 2.5 seconds while the agent goes on. The numbers count only while T3 can be heard. When the link is away, when T3's files were written two seconds or more after its last word, and for a thread T3 does not tell of, everything is read as before. When T3 wrote nothing at all, its files say so and the answer is given again too. A word from before the link was away or silent counts for nothing any more, nor does an answer that lacks a part, such as whether an agent works. Pages ask for such a conversation again with T3's next write, as before, and for the one they have open as soon as their own line to Dusk is there.
14. **A read that fails is made again before the page says so.** With a new message in an open conversation, the page read back to where the conversation began, and named T3's ID of a message for that. Dusk refused every ID that holds `%3A` or is longer than 200 characters, and T3 writes them like that. So in a conversation of 16 messages or more this read failed each time, and the new message did not show before the page was loaded again. Dusk now looks a message up by the ID it was given, whatever its shape, as it does with threads. A read also has room for eight new messages, so reading back is seldom needed. A read that fails for another reason is made again 2.5 seconds later, and the page says so only when that one fails too. A computer that wakes, for one, stops the reader it had started before it slept, because its clock went on meanwhile. More tries follow at longer distances, 30 seconds at most, until one works. What the server refuses shows at once, as it would refuse it again.
15. **An answer finds an older question.** Before an answer goes out, Dusk looks at the last 120 messages of the thread for the question and for anything that dealt with it. It looks for a question further back by its ID, up to 3,000 messages back, and that refused T3's longer IDs too, so the person was told that the question had closed. It now takes any ID. What it asks about the messages in between goes out in as many queries as their IDs need, because the reader takes a query as one argument and Linux allows 128 KiB for that. All of that takes several starts of the reader, one after another. So Dusk reads what lies further back first, with up to 60 messages before the question, and last the thread, the question itself, the newest messages and whether an answer that waited in T3 has gone to the agent. An older question is then judged by the same rules as a new one, and by the last word in the thread. A quick look for certain words right before the answer was tried and dropped: it held an answer back when a helper reported to the agent, and missed a question that the agent took back in plain words.
