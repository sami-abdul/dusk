## ADDED Requirements

### Requirement: A Tidying Run Can Only Answer
The text tidying sends was written by other people, and a model may do what a text asks. Dusk SHALL therefore start the subscription's program with nothing to act with: no tools that read files, run commands or search the web, and none of the person's tool servers, plugins, hooks or connectors. The run SHALL work in an empty folder made for it and deleted afterwards, and SHALL be told to keep no copy of the text. The text SHALL go only where the person's own program would send it. When the program cannot be started this way, nothing SHALL be sent, and Dusk SHALL say what to do in plain words.

#### Scenario: A chat asks for a mail to be sent
- **WHEN** the person's Claude Code or Codex has a mail server set up as a tool, and a waiting chat asks for a mail to be sent
- **THEN** the run is offered no such tool, the server is not started and no mail is sent

#### Scenario: A chat asks for a file
- **WHEN** a waiting chat asks for a private file to be read
- **THEN** the run has no tool that reads a file or runs a command

#### Scenario: Nothing is kept
- **WHEN** a run ends
- **THEN** the folder it worked in is gone and the program's session history holds none of the text

#### Scenario: Sign-in and address of the person's Codex
- **WHEN** the person's Codex settings keep the sign-in in the system's keychain or send requests to another address
- **THEN** the run uses the same sign-in and the same address

#### Scenario: A model provider of the person's own
- **WHEN** the person's Codex settings name a model provider other than the subscription
- **THEN** nothing is sent, and Dusk says that tidying cannot use this Codex and to pick another subscription

#### Scenario: The program is too old
- **WHEN** the program does not know one of the options that switch its tools off
- **THEN** nothing is sent, and Dusk says to update it
