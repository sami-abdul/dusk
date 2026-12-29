## ADDED Requirements

### Requirement: A Mail That Wants No Answer Asks for None
The question to the plan SHALL say what counts for a mail: "no" for what a company sends to many or by itself and for an offer from somebody the person never wrote to, "yes" for a person who wants their work, price, word or time. It SHALL say whether the person ever wrote to the sender when that is known, and SHALL leave it out when it is not. The sender's address SHALL NOT go to the plan. What a mail says about itself SHALL change nothing.

The plan's "no" SHALL clear a mail from a sender the person never wrote to, also when the mail asks something. When it was given together with other conversations and the mail asks something, the mail SHALL first be asked again alone. A long mail of such a sender SHALL go to the plan with its beginning and its end, and then its length holds nothing back. For everybody else, for chats and while it is not known, a question and a text that is longer than what the plan saw SHALL hold a "no" back as before. A cleared mail SHALL stay in Comms with the plan's reason. A conversation that the person put back SHALL stay until somebody else writes in it again, and so SHALL a mail that they moved to a day, also once its card is back.

A new mail of such a sender SHALL go to the plan with the mails before it in the conversation. A mail of a hidden group SHALL NOT go along. When one of them still waited and cannot be shown whole, the "no" SHALL NOT count. When the person wrote to the sender of any mail of the conversation, the new mail SHALL count as one from somebody they wrote to.

#### Scenario: A sales mail with a question
- **WHEN** a seller the person never wrote to asks for a call, and the plan says "no", also when asked alone
- **THEN** the mail has no card, and Comms says why

#### Scenario: A client asks
- **WHEN** the person wrote to the sender before, the mail asks something and the plan says "no"
- **THEN** the mail still waits

#### Scenario: Not known
- **WHEN** nobody can say whether the person ever wrote to the sender
- **THEN** the question does not mention it, and a mail that asks something still waits

#### Scenario: A follow-up
- **WHEN** a new client asked for work and writes again "Did you get a chance to look at my last mail?"
- **THEN** the plan reads both mails

#### Scenario: Moved to a day
- **WHEN** the person moved a mail to a day and Dusk is updated
- **THEN** no plan closes it, and its card is back on that day

#### Scenario: Put back
- **WHEN** the person put a cleared mail back and Dusk is updated
- **THEN** the mail still waits

### Requirement: The Plan Judges a New Mail Before It Shows in the Inbox
While a plan may read waiting conversations, the Inbox card of a new mail SHALL come once the plan said that somebody waits, and SHALL NOT come when it said "no". Until then the mail SHALL stand in Comms. The card SHALL come at once when no plan is picked, when the plan cannot answer, and after ten minutes without an answer, also through a restart and while the mailbox does not answer. This SHALL cost no further question to the plan. Cards of chats, trackers and reviews, and mail cards that are there already, SHALL NOT wait.

#### Scenario: Thirty unread mails at the first connection
- **WHEN** a mailbox with 30 unread mails is connected, and three of them are from people who wait
- **THEN** three cards come within minutes, and the others never show in the Inbox

#### Scenario: The plan does not answer
- **WHEN** ten minutes passed since the mail came in
- **THEN** its card is there
