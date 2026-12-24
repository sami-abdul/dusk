## ADDED Requirements

### Requirement: An Antigravity Plan Can Only Answer
Tidying SHALL run on an Antigravity plan that signs in with a Google account, under the same promise as on the others: a run can only answer. Dusk SHALL start Antigravity in a folder that stands in for the person's home folder, so that none of their instructions, skills, hooks, plugins or tool servers is there to load, with an agent that has no tools and with rules that refuse every command, file and web page. Dusk SHALL hand over the question only after Antigravity has said that it runs this agent under strict rules. When it says anything else, or nothing, Dusk SHALL stop it, and nothing is sent.

A run SHALL use the sign-in that T3 holds for the plan. Dusk SHALL NOT read, copy or change it. The folder, with everything Antigravity wrote into it, SHALL be deleted after the run. One that a crash left behind SHALL be deleted by a later run.

Dusk SHALL ask Antigravity for its version before a plan gets a card and before each run, in an empty folder. While it is too old, does not answer in time or is another program, the plan SHALL be listed with that reason, and tidying SHALL NOT move on to it.

Antigravity asks the model again until an answer has the form asked for, and each time counts against the plan. Dusk SHALL stop it after a few tries.

#### Scenario: The person's own set-up
- **WHEN** the person's Antigravity has instructions, skills, hooks and a mail server set up, and a waiting chat asks for a mail to be sent
- **THEN** the model reads none of the instructions and skills, no hook runs, the server is not started and no mail is sent

#### Scenario: Antigravity does not confirm
- **WHEN** Antigravity starts and does not name the agent without tools, or the strict rules
- **THEN** it is stopped before it has the question, and Dusk says that nothing was sent and to pick another plan

#### Scenario: Sign-in renewed during a run
- **WHEN** Antigravity renews the sign-in during a run
- **THEN** the sign-in that T3 holds stays as it was

#### Scenario: Too old
- **WHEN** the only Antigravity on this computer is older than 1.5.28, the first version all of this was tried with
- **THEN** its plans are listed with that reason and to update it, and it gets neither the sign-in nor a question

#### Scenario: Updated
- **WHEN** the person updates it and presses "Check again"
- **THEN** its plans get their cards

#### Scenario: The editor of the same name
- **WHEN** the program that T3 names for an Antigravity plan is the editor
- **THEN** the plan is listed with the reason that this is not the command-line version

#### Scenario: A company sets the rules
- **WHEN** a company sets the rules of Antigravity for the whole computer
- **THEN** its plans are listed with that reason, and no run starts on them

#### Scenario: Another way to sign in
- **WHEN** the sign-in method of an Antigravity plan in T3 is another than "Google account", such as a key
- **THEN** it is listed with that reason, and no run starts on it

#### Scenario: A secret that T3 does not hand on
- **WHEN** an Antigravity plan has the secret variable `GEMINI_API_KEY` in T3, which T3 takes away before it starts Antigravity
- **THEN** the plan has a card, and a run starts without that variable

### Requirement: The First Model and the Room of an Antigravity Plan
Until the person picks a model, an Antigravity plan SHALL start with Gemini 4 Neon on medium effort, by the same rules as the other plans. Its Gemini models and its others have limits of their own. The room on its card SHALL be that of the model on the card.

#### Scenario: Plan with the model
- **WHEN** T3 lists Gemini 4 Neon, Gemini 4 Carbon and Claude Opus 5.5 for an Antigravity plan
- **THEN** its card says "Gemini 4 Neon · Medium effort"

#### Scenario: The other models are used up
- **WHEN** 40% of the week for its Gemini models is used and the week for the others is used up
- **THEN** its card says "60% left", and tidying can run on it

### Requirement: No Question Is Cut
A program may leave out the middle of a long question without saying so, and the answer would then be about a conversation nobody showed it. Dusk SHALL NOT send Antigravity a question that is longer than it takes as a whole. Dusk SHALL put waiting conversations into as many questions as they need. One that does not fit into a question alone SHALL stay on the list, and the others SHALL still be looked at.

#### Scenario: Many long conversations
- **WHEN** twelve conversations wait and together they are longer than one question may be
- **THEN** they go out in several questions, and each of them reaches the model as a whole

#### Scenario: One conversation is too long
- **WHEN** tidying runs on an Antigravity plan and one waiting conversation is longer than a question may be
- **THEN** that conversation stays on the list, and tidying goes on with the next one

#### Scenario: Somebody wrote too much for a summary
- **WHEN** tidying runs on an Antigravity plan and somebody who waits wrote more than fits into a question
- **THEN** the others get their summaries, and this one gets theirs as soon as tidying runs on a plan that takes the question
