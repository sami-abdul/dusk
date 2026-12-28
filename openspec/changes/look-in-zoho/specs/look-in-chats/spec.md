## ADDED Requirements

### Requirement: A Look Searches A Zoho Mailbox
With the agreement for connected tools, a look SHALL search a connected Zoho mailbox by words, in every folder but the trash, spam, drafts, templates and mails that wait to be sent. A mail that is found SHALL come with the others of its conversation, and one without a conversation SHALL stand alone. Only letters and digits of the words SHALL go into the search, so that no sign in them can change what is asked. A mail SHALL count as the person's only when it lies in the folder of sent mail. Every sender, recipient and copy that Zoho names SHALL count for whose a conversation is, and where Zoho names no recipients the mail SHALL stay out. An answer with an error in it, a list that is no list, a row without an ID and a conversation without the mail that was found SHALL count as not read, and never as nothing there. Dusk SHALL ask the mailbox at most two things at once for all looks together, and SHALL stop asking once the account, its groups or the agreement changed.

#### Scenario: Found in the sent mail
- **WHEN** the person sent the text for Kim from Zoho two years ago
- **THEN** a search for its words finds it as the person's, and it comes with Kim's answer

#### Scenario: Signs in the words
- **WHEN** the words to search for hold `::`, `"` or `:or:`
- **THEN** Zoho gets their letters and digits alone, and each of the words has to be there

#### Scenario: Another client in copy
- **WHEN** somebody of Contoso is in copy of a mail and the card belongs to Northwind
- **THEN** the mail does not appear on that card

#### Scenario: More mails than a look reads
- **WHEN** a conversation has more than 300 mails
- **THEN** it counts as not read, and the card says so

### Requirement: A Look Leaves Zoho Mails Unread
A look SHALL NOT make a trial of its own to find out whether reading a text marks its mail as read. As long as Dusk does not know from the Inbox that a mail stays unread, a look SHALL NOT read the text of a mail that is unread or of which Zoho does not say it. Its first lines from the list SHALL stand for it, together with the words that the rest is not opened. What was written after such a mail in its conversation SHALL stay out, since nobody knows what the rest asks for.

#### Scenario: Zoho marks what is read
- **WHEN** Zoho marks a mail as read once its text is read, and an unread mail is found
- **THEN** only its first lines appear, with "the rest of a mail that you have not opened", and it is still unread

#### Scenario: A mail stays unread
- **WHEN** Dusk knows from the Inbox that reading leaves a mail unread
- **THEN** a look reads the whole text
