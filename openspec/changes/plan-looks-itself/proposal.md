## Why

An agent asks the person to send somebody a text, and the text stands hundreds of messages back. The plan that reads the ask gets one page of the thread, so the card says that no text was found and the person has to ask the agent for something that they wrote themselves.

## What Changes

- When a request needs a text, a question, a link or a file that does not stand in what the plan read, Dusk starts a look for that one thing, back to the first message of the thread.
- The plan has no tool. It names words to search for and entries to open, and Dusk brings them. It decides how far it goes.
- The card shows what was found, word for word. When the thread holds only what somebody is to be asked, it shows those lines and offers to ask the agent for the finished text.
- When nothing is there, the card says so and names where it looked and what could not be read.
- What was found is kept with the item, so each thing is looked for once.
- The connected tools can join through the same door later. They need an agreement of their own.

## Capabilities

### New Capabilities
- `plan-looks-itself`: how a look starts, what it may read, when it ends and what the card shows.

### Modified Capabilities

## Impact

- `server/src/look/` (new): the places, the look, and the line in which looks wait
- `server/src/asks/`: an item that misses something starts a look and takes what it found
- `server/src/t3-host/`: the search inside one thread of a linked T3
- `packages/shared`: what a found thing says of its place, and the agreement `looking`
- `web`: the box of a question
