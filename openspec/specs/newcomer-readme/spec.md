# newcomer-readme Specification

## Purpose
What the README holds, so that a person who has never seen Dusk can install, use, update and remove it, and how it stays right.

## Requirements

### Requirement: A README For A Newcomer
The README SHALL be enough for a person who has never seen Dusk to install, open, stop, update, move and remove it. It SHALL explain a word that Dusk uses in its own way, such as plan and tidying, where it uses it first. It SHALL say what Dusk is with one picture, what a person needs, the commands to install it, what they see next, how a phone opens it, where their data is, what leaves the computer and when, and what to do when something fails. What only some people need SHALL be on pages in `docs/`, which the README links to. An unpacked archive SHALL hold those pages. None of them SHALL name a tool that a newcomer cannot get.

#### Scenario: From nothing to a running Dusk
- **WHEN** a person on a clean computer with Node.js 24 types the commands under "Install" as they are written
- **THEN** Dusk runs, starts again when they log in, and the last command ends with the address to open

#### Scenario: Read once
- **WHEN** a person has read the README once
- **THEN** they know which tools they can connect and how often Dusk reads those, what a plan and tidying are and what happens without a plan, how to stop Dusk and start it again, how to update when they got Dusk as a file, and that one Dusk is enough for several computers

#### Scenario: On a real Mac
- **WHEN** the Mac check runs
- **THEN** it types the README's own commands for installing, starting over, the address for other devices, moving and removing, and fails when one of them does

#### Scenario: Keys
- **WHEN** a shortcut of the app changes and `docs/shortcuts.md` does not
- **THEN** a test fails
