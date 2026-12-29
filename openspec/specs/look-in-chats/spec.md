# look-in-chats Specification

## Purpose
What a look by the plan reads in chats, mail and notes, whose it is, who wrote it, and what stays out.

## Requirements

### Requirement: A Look Searches Chats Mail And Notes
With the agreement for connected tools, a look SHALL search the messages of WhatsApp on the Mac, Slack, Missive, Outlook and the notes that Dusk reads on this computer, of any age. An opened chat message SHALL come with up to ten messages before and ten after it, and an opened mail with the others of its conversation. A message in the notes SHALL be read whole up to 400,000 characters, and a call with its transcript. What is longer SHALL say that its rest is missing. A call SHALL show its day in its title and SHALL NOT show an hour that no note names. A look SHALL NOT write, send or mark anything as seen, and SHALL NOT ask a service for a wider access. Where a computer has no WhatsApp, no such account or no notes, there SHALL be no such place, and nothing SHALL say so.

#### Scenario: A text from long ago
- **WHEN** the person wrote the text for Kim in WhatsApp 5,000 messages ago
- **THEN** a search for its words finds it, and the opened entry has the messages around it

#### Scenario: A voice note
- **WHEN** a voice note without a text stands next to the opened message
- **THEN** the entry says that a voice note could not be read

#### Scenario: A computer without them
- **WHEN** no chat, mail account or notes are there
- **THEN** a look stays in the thread, and the card names none of them

#### Scenario: The last words of a long call
- **WHEN** the text was said at the end of a transcript of 150,000 characters
- **THEN** a search for its words finds the call, and the opened entry holds them

### Requirement: Only What The Person Chose And Whose It Is
A look SHALL search only WhatsApp chats that the person chose, only Slack channels that Dusk is in, and only notes that Dusk shows as conversations. What Dusk would file under another client than the card's, or under a hidden group, SHALL never appear, neither as a hit nor opened. Every name in a conversation SHALL count: everybody in it but the person with all names that the service has for them, each recipient that a note names, its titles and subjects, and the name that a channel has now. Each of them that names a client SHALL name the card's, else the conversation stays away. A colleague is somebody with an address at a domain where the person has one too, other than at a service that is open to all. Colleagues SHALL count only where no other name in the conversation names a client. A note SHALL NOT appear under another client than the one that Comms files it under. What names no client SHALL count as nobody's and may appear. An account that the person gave to certain groups SHALL be searched only for cards of these groups. In a chat that names no client, a message by somebody whose name names another client SHALL stay out, and SHALL still count for what stands behind it. In a chat that names the card's client everybody may write. The account, the choice and the names SHALL be read anew for every search and every opened entry, and once more right before something is given back. A question SHALL go only to the account that the search began with, and only while that serves the card's group. Before each question to the plan and before the look ends, what may no longer be shown SHALL leave the look.

#### Scenario: A chat that was not chosen
- **WHEN** WhatsApp holds the words only in a chat that the person did not choose
- **THEN** no hit names that chat

#### Scenario: A chat of another client
- **WHEN** the card belongs to Northwind and the words stand in a chat that Dusk files under Contoso
- **THEN** that chat does not appear, also when it is asked for by its key

#### Scenario: A chat taken out meanwhile
- **WHEN** the person takes a chat out of their choice while a look goes on, also while that chat is being read
- **THEN** the look finds nothing in it any more
- **AND** what it had found there is in no further question to a plan and on no card

#### Scenario: Another account in the middle of a search
- **WHEN** the person connects another mailbox, or gives this one to another client, while Dusk asks it for its folders
- **THEN** the words of the card go to neither

#### Scenario: A colleague in a mail with a client
- **WHEN** Kim of Northwind and somebody from the person's own firm are in a mail, and that firm is a group of its own
- **THEN** the mail appears on Northwind's cards alone

#### Scenario: Two clients in one mail
- **WHEN** people of Northwind and of Contoso are in a mail, and the person has an address at neither
- **THEN** the mail appears on the cards of neither

#### Scenario: The person takes the agreement back
- **WHEN** the person takes back their agreement while Slack is being read back
- **THEN** no further question goes to Slack, and what was read of it is forgotten, also when that was the last answer

### Requirement: Who Wrote It
The person's own messages SHALL count as theirs, and everybody else's as somebody else's with the name that Dusk shows. A mail SHALL count as the person's only when their mailbox says that they sent it, whatever its sender line says. A quoted or forwarded mail SHALL belong to whoever wrote it first, SHALL NOT count as the words of the one who sent it on, and SHALL never count as the person's.

#### Scenario: A quoted text in a reply
- **WHEN** Kim answers a mail and the text of Lee stands quoted below
- **THEN** the opened entry has Kim's own words under Kim, and the quote under Lee

#### Scenario: A mail with the person's address as its sender
- **WHEN** a mail in the inbox names the person's own address as its sender
- **THEN** its text is not offered as the person's

### Requirement: Codes And Passwords Of Chats Stay Out
A one-time code, a password and a link that signs somebody in SHALL go to no plan, in a hit as well as in an opened entry. A message that comes after somebody else's question for a password, a key, a code or a sign-in SHALL stay out whoever wrote it, also when it does not name what it is. What stood before a message SHALL be known whole, or the message stays out: the ten before it in time, those before it in its own thread, and each one of the same moment, also of the moment of the tenth. A part that a service names or counts and did not give, or refused, SHALL count as not known, and so SHALL a mail without its body. A message without a time among others that have one SHALL stay out and SHALL count for all of them. A mail SHALL be judged by its subject and its text together, and by all that it quotes or passes on with the subjects there, also what is not shown because it stands elsewhere. A subject SHALL count when its mail has no words. Notes with the same thread ID SHALL be one conversation. A question for a password in a subject SHALL count for each mail below it. A number that begins the line behind one that names a code and ends with a colon SHALL be a code. A title that is nothing but a number SHALL be judged by each mail that has it as its subject. An answer of a service that is not in its usual form, or has a row without its ID, SHALL count as a failed read, and never as nothing there.

#### Scenario: A code from a bank
- **WHEN** a message says "482 913 is your code for Northwind Bank"
- **THEN** no question to a plan holds the number

#### Scenario: A password without a name
- **WHEN** Lee asked "what's the password for the shop?" and Kim answered "harbour-7-lamp"
- **THEN** neither a hit nor an opened entry has the answer

#### Scenario: A password said in a call
- **WHEN** somebody in a call asks for a password and the next line of its transcript says it
- **THEN** that line is neither in the hit nor in the opened call

#### Scenario: A thread that Slack refuses
- **WHEN** Slack does not let Dusk read a thread, and an answer from it was also sent to the channel
- **THEN** that answer stays out, and Dusk does not ask for the thread again

#### Scenario: A question in a quote
- **WHEN** a mail answers "What's the password for the shop?" and has that question only as a quote, or as the subject above one
- **THEN** the mail stays out, in a mailbox as well as in the notes

#### Scenario: A message that is counted and not there
- **WHEN** Missive counts two messages in a conversation and gives one
- **THEN** that one stays out, and the look says that older messages were not read

#### Scenario: A code named in the subject
- **WHEN** a mail has the subject "Your one-time code" and the number stands in its text
- **THEN** no question to a plan holds the number

### Requirement: A Slow Service Holds Nothing Up
Where a service cannot search by words, Dusk SHALL read it back in parts, the likeliest first, and SHALL keep what it has read for later searches. It SHALL leave the greater part of what the service allows to the sync of the Inbox. While a place is still reading, the look SHALL use what it already has, SHALL say on the card that it goes on, and SHALL NOT end with "not there". When a service asks to wait, the look SHALL wait that long and go on where it stopped. A place that cannot be read SHALL end nothing but its own part of the look. When one of several questions to it fails or the look has its end, the others SHALL ask nothing more. Reading a long text SHALL let other work of the server go on in between.

#### Scenario: Slack asks to wait
- **WHEN** Slack answers a page with "wait a minute"
- **THEN** the look waits a minute and goes on with that page
- **AND** the pages before it are not read again

#### Scenario: A Mac that refuses the file
- **WHEN** macOS does not let Dusk read WhatsApp's file
- **THEN** the look goes on without it, and the card says that WhatsApp could not be read

### Requirement: A Look Searches A Zoho Mailbox
With the agreement for connected tools, a look SHALL search a connected Zoho mailbox by words, in every folder but the trash, spam, drafts, templates and mails that wait to be sent. A mail that is found SHALL come with the others of its conversation, and one without a conversation SHALL stand alone. Only letters and digits of the words SHALL go into the search, so that no sign in them can change what is asked. A mail SHALL count as the person's only when it lies in the folder of sent mail. Every sender, recipient and copy that Zoho names SHALL count for whose a conversation is, an address also when the name before it says that there is nobody, and where Zoho names no recipients the mail SHALL stay out. Zoho names no blind copies, so a mail from the person that names no address but their own SHALL count as not read, also its copy in the Inbox. Before the text of a mail is used, its conversation SHALL be listed anew, since a mail that came meanwhile can name another client. An answer with an error in it, a list that is no list, a row or a folder without an ID, the text of another mail, a conversation without the mail that was found and one of which Zoho counts more mails than it lists SHALL count as not read, and never as nothing there. Dusk SHALL ask the mailbox at most two things at once for all looks together, and SHALL stop asking once the account, its groups or the agreement changed.

#### Scenario: Found in the sent mail
- **WHEN** the person sent the text for Kim from Zoho two years ago
- **THEN** a search for its words finds it as the person's, and it comes with Kim's answer

#### Scenario: Signs in the words
- **WHEN** the words to search for hold `::`, `"` or `:or:`
- **THEN** Zoho gets their letters and digits alone, and each of the words has to be there

#### Scenario: Another client in copy
- **WHEN** somebody of Contoso is in copy of a mail and the card belongs to Northwind
- **THEN** the mail does not appear on that card

#### Scenario: Only blind copies
- **WHEN** the person writes to themself with somebody of Contoso in blind copy
- **THEN** the mail does not appear on a card of Northwind, and the card says that something was not read

#### Scenario: Another client joins
- **WHEN** a mail was found for Northwind, and an answer with somebody of Contoso in copy comes before it is opened
- **THEN** the mail does not open on that card

#### Scenario: A mail is missing in the list
- **WHEN** Zoho counts two mails in a conversation and lists one of them, which holds a password
- **THEN** the conversation counts as not read, and the password does not appear

#### Scenario: More mails than a look reads
- **WHEN** a conversation has more than 300 mails
- **THEN** it counts as not read, and the card says so

### Requirement: A Look Leaves Zoho Mails Unread
A look SHALL NOT make a trial of its own to find out whether reading a text marks its mail as read. As long as Dusk does not know from the Inbox that a mail stays unread, a look SHALL NOT read the text of a mail that is unread or of which Zoho does not say it. Dusk SHALL look at the mark of a mail right before it reads the text, and SHALL count no mail as opened by a list of unread mails that was cut. The first lines from the list SHALL stand for a mail that is not opened, together with the words that the rest is not opened. What was written after such a mail in its conversation SHALL stay out, since nobody knows what the rest asks for. Nobody knows either what such a mail quotes. So a word in its first lines that can be a password SHALL stay out, first lines from the folder of sent mail SHALL NOT count as the person's words, and nothing SHALL show of a mail that answers one which is in no list. Where the first lines stand for a mail, any single word of up to 12 letters with a colon behind it SHALL count as the sign of an answer when its subject begins with it.

#### Scenario: Zoho marks what is read
- **WHEN** Zoho marks a mail as read once its text is read, and an unread mail is found
- **THEN** only its first lines appear, with "the rest of a mail that you have not opened", and it is still unread

#### Scenario: Marked as unread meanwhile
- **WHEN** the person marks a mail as unread while a look reads others of its conversation
- **THEN** its text is not read, and it is still unread

#### Scenario: A mail stays unread
- **WHEN** Dusk knows from the Inbox that reading leaves a mail unread
- **THEN** a look reads the whole text
