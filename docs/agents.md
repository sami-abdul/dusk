# What your agents write

Dusk reads the last thing an agent wrote in [your threads](t3.md#which-threads-show-up) and makes a card when it waits for you. That works with every agent T3 runs, as they are. With a few lines in their instructions the cards say more.

## What becomes a card

| The agent | In Dusk |
|---|---|
| ends with a question to you, or a request such as "Please confirm." | A card with the question, and an alert |
| is done and offers more, such as "Want me to add tests too?" | A card without an alert |
| asks with T3's own form, or wants an approval | A card, and an alert |
| stops with an error | A card that says so, and an alert |
| only reports what it did | No card |

The card of a question stays until you answer it in Dusk or write in its thread in T3. It also goes when the agent asks something newer, with or without the lines below, or ends the same turn with `DONE`. It stays when you ask something back in Dusk, and when the agent goes on by itself, for example because a test in the background ends, whatever it writes then. What one agent asks another makes no card.

When you connect a computer, its questions of the last three days come along.

## Exact cards

An agent can say itself what it needs. Its card then has every question on its own, each with the answer the agent proposes, and one key takes all the safe ones.

Put this into the file your agents read. That is `CLAUDE.md` for Claude Code, and `AGENTS.md` for Codex and most others. In the folder of a project it counts there. In `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` it counts for everything on that computer.

```markdown
## The last lines of a message

End the last message of every turn with three lines like these, as plain text and not in a code block:

NEEDS YOU
Needs operator: Which region should the server run in, Frankfurt or Dublin?
Default: Frankfurt

The first line is one of these:

- NEEDS YOU when you wait for my answer
- DONE when the work is finished and nothing you asked me is open
- RUNNING when you go on without me
- FAILED when you could not finish

Write a `Needs operator:` line for each thing you need from me, and under each a `Default:` line with the answer you propose. When you need nothing, write `none` after both.
```

Dusk goes by these lines alone where a message has them. A question in the text above them then makes no card of its own. A `Needs operator:` line makes a card under every word. Under `RUNNING` that card alerts at once only for a sign-in, and under `DONE` for nothing, so an agent that waits for you has to write `NEEDS YOU`. What names a day alerts on that day under every word.
