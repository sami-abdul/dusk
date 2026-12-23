## ADDED Requirements

### Requirement: A new thread is offered only where a project is known
The command palette SHALL offer to start a new thread only while Dusk knows at least one T3 project of this computer. Every new thread needs a project, and Dusk learns the projects from T3's history reader, which most computers do not have.

#### Scenario: No project is known
- **WHEN** a person opens the command palette, or types "new thread" in it, on a computer without that reader
- **THEN** the palette does not offer to start a thread

#### Scenario: Projects are known
- **WHEN** Dusk knows three projects and a person opens the command palette
- **THEN** the palette offers to start a thread and says that there are three projects

### Requirement: A sync is described without tools that only some computers have
The command palette SHALL say what a sync reads in words that are true on every computer, and SHALL name no tool that a person may not have.

#### Scenario: A computer with T3 and nothing else
- **WHEN** a person opens the command palette on it
- **THEN** the line under the sync names T3, trackers and messages, and no other tool

### Requirement: A command is found by its own words
The command palette SHALL find a command by any part of the name it shows, and by other common words for the same thing.

#### Scenario: Typing what is on the screen
- **WHEN** a person types "activity log" and the palette has the command "Open recent activity log"
- **THEN** the palette shows that command
