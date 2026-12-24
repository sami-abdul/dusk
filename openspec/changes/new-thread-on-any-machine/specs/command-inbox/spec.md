## MODIFIED Requirements

### Requirement: Direct New Workstream Launcher
"Start a new thread" in the command palette SHALL open a window that asks for the machine, the project, the plan and the first message, and starts one T3 thread on that machine. The live state SHALL name the projects a thread can start in: those that T3 lists on each connected machine that takes replies, and those of the history reader for this computer while its T3 is not in Connections, refuses the app or may only be read. Archived and excluded projects and those of a hidden workspace SHALL be left out, and no folder SHALL reach the page, also not in T3's own words about a start that failed. The machine SHALL be asked for only when more than one is known. A machine that cannot take a thread now SHALL be named with its reason, and not be offered.

The command SHALL stand in the palette while a project is listed, while a machine is in Connections, and while the window holds a text or a start whose outcome is not known. Its second line SHALL say which of these it leads to, and SHALL tell a start that is still under way from one whose outcome is not known.

An empty window SHALL begin with the project of the last start from that browser, or with the only project there is, and otherwise with none. For that the browser SHALL keep the machine and the project, and nothing the person wrote. A picked project SHALL stay with the text typed for it, also when T3 no longer lists it, and nothing SHALL start until another one is picked.

The plan SHALL be the one T3 would pick for that project until the person picks another, and the list SHALL show the plans of the picked machine alone. A title, a worktree of its own and its branches SHALL stand in a closed part. The worktree SHALL be ticked as T3 is set for that project until the person says otherwise, also after a start that T3 refused.

`POST /api/threads/start` SHALL need the same sign-in as every other write, and SHALL check the machine, the project, the title, the plan, the model, its options and the git names before anything is sent. After a start the page SHALL say on which machine it runs and offer to open it in T3. Typed text SHALL stay until T3 has confirmed the start. A start whose outcome was not known before an update SHALL still be shown as such after it.

#### Scenario: Somebody without the operator's kit
- **WHEN** a person has connected this computer, has no history reader, and opens "Start a new thread"
- **THEN** the window lists the projects of T3 on this computer, and one press starts a thread there

#### Scenario: A thread on another machine
- **WHEN** Laptop and Studio are connected and the person picks Studio, one of its projects and a plan of Studio
- **THEN** the thread starts on Studio, the notice names Studio, and its button opens the thread in T3

#### Scenario: A machine that cannot take a thread
- **WHEN** Studio is offline or can only be read
- **THEN** the window names Studio with that reason, it cannot be picked, and a text typed for it stays

#### Scenario: The only machine refuses the app
- **WHEN** Studio is the only machine, the answer to a start there got lost, and T3 on Studio ends the connection
- **THEN** the palette still has "Start a new thread", with the line that it is not known whether the last one started
- **AND** the window shows that start with its text

#### Scenario: A start that takes a while
- **WHEN** the person closes the window while T3 makes a worktree for the thread, and opens the palette
- **THEN** "Start a new thread" has the line that the last one is still starting

#### Scenario: Several projects
- **WHEN** a person who never started a thread from this browser opens the window, and T3 lists two projects
- **THEN** none is picked, and the button starts nothing until one is

#### Scenario: T3 refuses the start
- **WHEN** the person names a branch that the project does not have
- **THEN** the window says so with the name of the project and of the branch, the text stays, and no thread is left in T3

#### Scenario: The picked plan is signed out
- **WHEN** the person starts a thread with a plan that is signed out on that machine
- **THEN** the window names the plan and the machine and says that it is signed out, the text stays, and nothing is sent to T3
- **AND** the same happens when they left the plan to T3 and T3 is set to that one

#### Scenario: Excluded project or invalid git ref is rejected
- **WHEN** a request names an excluded project, a project the machine does not have, a git name that starts like a flag, or a model without its plan
- **THEN** `POST /api/threads/start` answers with HTTP `403`, `404` or `400` and nothing is sent to T3

#### Scenario: T3 does not answer
- **WHEN** a start went out and no answer came back
- **THEN** the window says that it is not known whether the thread started, keeps the text, and its button tries the same start again
