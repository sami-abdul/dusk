## ADDED Requirements

### Requirement: The page says that Dusk is being updated
When the update command stops Dusk to start another version in its place, every open page SHALL say that Dusk is being updated and that the page carries on by itself. It SHALL show no command that starts Dusk. A page that is opened or reloaded in the same browser meanwhile SHALL say the same, and so SHALL a request that fails. When Dusk does not answer for three minutes, the page SHALL say what it finds then, with the command. A stop for any other reason SHALL NOT be called an update.

#### Scenario: An update runs while a page is open
- **WHEN** a person updates Dusk in a terminal and the update stops the old version
- **THEN** the page says "Dusk is being updated" instead of "Dusk is not running", without a command, until the new version answers

#### Scenario: The page is reloaded in the middle of it
- **WHEN** a person reloads the page on the computer that runs Dusk while the update changes over
- **THEN** the page that the browser keeps for a stopped Dusk says "Dusk is being updated", and opens Dusk as soon as it answers

#### Scenario: Dusk is stopped by hand
- **WHEN** a person stops Dusk, also after an update that a power cut ended
- **THEN** the page says "Dusk is not running", with the command

#### Scenario: Neither version starts
- **WHEN** Dusk does not answer for three minutes after the update stopped it
- **THEN** the page says "Dusk is not running", with the command

### Requirement: An open page takes the version that runs
Each time Dusk answers again, an open page SHALL find out whether it is made of the files that Dusk gives out now. When it is not, it SHALL load itself anew without a press, as soon as that takes nothing from the person: no text that is typed and not sent, no attached file, no selection, no pick that is not saved yet, no open window or menu, no text field in use, no dictation, no change on its way, and no press or key for thirty seconds. Until then one line on top SHALL say that Dusk runs another version, with one button that loads the page anew at once. The page SHALL come back to the screen, the card, the list and the conversation in Comms or the section of Settings that was open, and SHALL say once which version runs. Text typed in a reply SHALL still be there. The page SHALL NOT load itself anew twice for the same version, and SHALL NOT do so after a start of the version it is from.

#### Scenario: Nothing is typed
- **WHEN** Dusk is updated while a page shows a card and nobody touches it
- **THEN** the page loads itself anew as soon as the new version answers, shows the same card, and says which version runs

#### Scenario: A reply is half typed
- **WHEN** Dusk is updated while a reply is half typed
- **THEN** the page stays as it is and says in one line that Dusk runs another version, and the button in it brings the new page with the text in the reply

#### Scenario: The reply is sent
- **WHEN** the person sends that reply instead, and touches nothing for thirty seconds
- **THEN** the page loads itself anew by itself

#### Scenario: Dusk refuses the page right after the update
- **WHEN** the new version cannot say yet whose device the page is on, or somebody has to sign in first
- **THEN** the page finds out about the new version as soon as it is let in

#### Scenario: Dusk only starts again
- **WHEN** Dusk is restarted without another version
- **THEN** the page carries on as it is

#### Scenario: Back to the version before
- **WHEN** a person runs `update.sh --back`
- **THEN** the open page takes the page of the version before in the same way
