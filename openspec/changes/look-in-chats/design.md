## Context

A place has `search` and `open`. Five sources differ in how they are asked and are the same in all the rest: entries are messages in a conversation, somebody wrote each, and what stands before a message decides whether it may go out.

## Decisions

- **One shape.** Each source answers two questions: which messages hold the words, and what stands around these. One module makes hits and entries of that, so whose a message is and what stays out is decided in one spot.
- **What stands before.** A source gives each message its time and names the times of which something is not read. `talk.ts` alone decides from that, so no source has a rule of its own.
- **WhatsApp.** One query for each 20,000 messages, each a short read of its own, so WhatsApp and Dusk go on meanwhile. The choice of chats is read again after each.
- **Outlook.** `$search` finds words in sender, subject and body. Its answers come by date, so each word is asked for by itself and all of them together. `partsOfMail` tells a sender's own words from what they quote, for all mails alike. A mail is the person's when it lies in Sent Items, because anybody can write any sender.
- **Missive.** Its interface has no search in texts. Dusk reads the list of conversations back, keeps subjects and names in memory, and opens those that hold a word there. A mail is the person's when Missive names them as its author.
- **Slack.** `conversations.history` and `conversations.replies` are read back channel by channel, first those whose name holds a word, then direct messages. An app that is no internal one gets 15 messages a minute. Dusk sees that by the size of a page and then takes one turn in three. What was read stays in memory until no look has asked for an hour. The list of channels is read again after half an hour, and a channel that is no longer in it goes.
- **Whose it is.** By all names in a conversation, not by the first one that fits. A colleague's name counts last, since a firm can be a group of its own and would keep every mail with a client away. The pattern of a group can also name a tool, such as each file of WhatsApp. That counts where nothing else does. Notes go through the function that Comms files them by. What names no client is nobody's and may appear. An account that the person gave to some groups serves only these.
- **Notes are read whole.** Comms shows the first 4,000 characters of a message and of a call no transcript. The parsers take the limit from their caller, so Comms keeps that, and a look gets up to 400,000 characters, with the transcript. A call stays one entry, and a look opens it around the words. No note says at what hour a call was. So its day stands in the title and only orders it, and no hour is made up.
- **Inside a call.** Each line of it counts like a message in a chat, so the ten lines after a question for a password stay back. A transcript breaks sentences, so a line is read together with the two before it.
- **Still reading.** A place can answer with what it has and say when to come back. The look uses that at once, and does not end with "not there" before the place is through.

## Risks

- A bot of Slack does not say who the person is. Dusk goes by their full name there, as in Comms.
- Some ordinary messages stay away: what follows a message in the notes that is longer than 400,000 characters, ten lines of a call after a question for a password, the numbers in a mail whose subject names a code, and a mail with people of two clients.
- A new question in an old Slack thread that was read before is not known until an answer to it is also sent to the channel, or the thread is read anew. Slack does not say which old threads have news.
- A quoted mail shows as its first writer's words, with the name in the quote, and never as the person's: whoever sends a mail can write any quote.
