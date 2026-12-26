## ADDED Requirements

### Requirement: Every Plan Is In The List
Every plan that is on in T3 SHALL be in the list where the person picks the plan for tidying. A plan that tidying can use SHALL have a card. Any other SHALL stand in a row below the cards, with its logo, its name, the reason in a few words, and what to do when something helps. A row SHALL NOT be pickable. Without any card, the rows SHALL also name the Claude, Codex and Antigravity plans that are turned off in T3 or whose program T3 cannot find, and the text above them SHALL say that none of the plans can tidy yet. It SHALL say that there is no plan to pick only when T3 names none at all.

While the plan the person picked stands in such a row, Dusk SHALL say that it cannot tidy, and SHALL NOT say that it is gone from T3. Tidying SHALL use another plan that can run, or raise the Needs You card with the reason when none can. The list SHALL hold no email address, no folder and no value of a variable.

#### Scenario: Only T3 is signed in
- **WHEN** the only plan in T3 is a ChatGPT account connected in T3 itself
- **THEN** its row says that T3 keeps this sign-in to itself, and that signing in to Codex itself, under Settings and Providers in T3, helps

#### Scenario: Another agent
- **WHEN** Codex and Cursor are on in T3
- **THEN** Codex has a card, and the row of Cursor below it says that tidying runs on Claude, Codex and Antigravity plans only

#### Scenario: Nothing set up
- **WHEN** Claude is turned off in T3 and T3 cannot find the program of Codex
- **THEN** the step says "None of your plans can tidy yet", and a row for each says which of the two it is and what to do

#### Scenario: Room in Health, and no card
- **WHEN** Health shows how much room a plan has, and tidying cannot use that plan
- **THEN** setup and Settings name that plan with the reason, and do not say "No plan to pick yet"

#### Scenario: Picked plan cannot tidy any more
- **WHEN** tidying runs on "Studio Max" and Dusk no longer finds its program, while another plan has room
- **THEN** the next pass uses the other plan, and Settings says that "Studio Max" cannot tidy, with the reason in its row

#### Scenario: T3 is silent
- **WHEN** T3 does not answer, and the only plan its settings name is the picked one, whose program Dusk cannot find
- **THEN** setup and Settings say that the plans could not be read, show the row of that plan with the reason, and do not say that tidying stays on it

### Requirement: A Run Uses The Account T3 Uses
Tidying SHALL start a plan's program with the folder, the program and the variables that T3's settings name for that plan. Where T3 names no folder, the program's own usual folder SHALL serve, also for a plan the person added. Where Dusk cannot do the same as T3, the plan SHALL be listed with the reason and SHALL NOT run:

- T3 keeps the sign-in to itself.
- T3 keeps a variable secret that says who signs in or where requests go, by its name.
- The folder lies outside the person's home folder and T3's own, or nothing gives its full path.
- The launch arguments in T3 name settings, a profile or an address.
- Its Codex sends requests to a provider or address that tidying cannot use, or a company sets the tools of it.
- Dusk cannot find the program, neither where T3 looks nor where programs are usually installed for the person.

A secret variable for something else, such as a key for a tool or for another program, SHALL NOT count, because a run has no tools. The key of a cloud that Claude Code can sign in through SHALL count for a Claude plan, because Claude Code's own settings may tell it to. Dusk SHALL NOT read a secret of T3's, and SHALL NOT show or log the value of any variable.

#### Scenario: Address in a variable
- **WHEN** a Claude plan has the variable `ANTHROPIC_BASE_URL` in T3 as plain text
- **THEN** a run sends its request to that address, as T3 does

#### Scenario: Secret key
- **WHEN** a Claude plan has the variable `ANTHROPIC_API_KEY` in T3 and T3 keeps it secret
- **THEN** no run starts on that plan, and its row says that only T3 can read this variable

#### Scenario: Secret for a tool
- **WHEN** a Claude plan has the secret variables `GITHUB_TOKEN` and `OPENAI_API_KEY` in T3
- **THEN** the plan has a card, and a run starts without those variables

#### Scenario: Plan added without a folder
- **WHEN** the person added Codex once more in T3 and named no folder
- **THEN** the plan has a card, and a run uses Codex as it is signed in on this computer

#### Scenario: Program not found
- **WHEN** Dusk cannot find the program of a plan
- **THEN** its row says so and that T3 takes the full path as "Binary path", and no run starts on it
