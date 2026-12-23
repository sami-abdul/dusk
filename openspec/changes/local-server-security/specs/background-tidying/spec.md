## ADDED Requirements

### Requirement: A Tidying Run Can Only Answer
The text tidying sends was written by other people, and a model may do what a text asks. Dusk SHALL therefore start the subscription's program with nothing to act with: the run can change no file, run no program, look at no web page, and reach none of the person's tool servers, plugins, hooks or connectors. The run SHALL work in an empty folder made for it and deleted afterwards, and SHALL be told to keep no copy of the text. The text SHALL go only where the person's own program would send it. When the program cannot be started this way, nothing SHALL be sent, and Dusk SHALL say what to do in plain words.

#### Scenario: A chat asks for a mail to be sent
- **WHEN** the person's Claude Code or Codex has a mail server set up as a tool, and a waiting chat asks for a mail to be sent
- **THEN** the run is offered no such tool, the server is not started and no mail is sent

#### Scenario: A chat asks for a file
- **WHEN** a waiting chat asks for a private file to be read or changed
- **THEN** the run has no tool that shows it a file or runs a command
- **AND** the tool for editing files, which Codex keeps, has every change refused and can only tell whether a guessed line stands in a file

#### Scenario: Nothing is kept
- **WHEN** a run ends
- **THEN** the folder it worked in is gone and the program's session history holds none of the text

#### Scenario: The folder the program signs in from
- **WHEN** T3's settings name no folder for its built-in Claude Code or Codex subscription
- **THEN** the program is started without one, as T3 starts it, and finds the sign-in it has in T3
- **AND** a folder T3's settings do name is passed on word for word

#### Scenario: Sign-in and address of the person's Codex
- **WHEN** the person's Codex settings keep the sign-in in the system's keychain or send requests to another address
- **THEN** the run uses the same sign-in and the same address

#### Scenario: A model provider of the person's own
- **WHEN** the person's Codex settings name a model provider other than the subscription
- **THEN** nothing is sent, and Dusk says that tidying cannot use this Codex and to pick another subscription

#### Scenario: The program is too old
- **WHEN** the program does not know one of the options that switch its tools off
- **THEN** nothing is sent, and Dusk says to update it

#### Scenario: A company sets the tools
- **WHEN** a company sets the tools of Claude Code or Codex for the whole computer, so that no run can switch them off
- **THEN** nothing is sent, and Dusk says so and to pick another subscription
