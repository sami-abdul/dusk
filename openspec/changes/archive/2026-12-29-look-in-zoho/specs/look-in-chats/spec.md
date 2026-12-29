## ADDED Requirements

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
