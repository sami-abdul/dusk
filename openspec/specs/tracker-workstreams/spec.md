# tracker-workstreams Specification

## Purpose
Shows the pull requests that wait on the person in the Workstreams tab, also when GitHub is the only tool they have.

## Requirements

### Requirement: A Connected GitHub Account Fills Workstreams
With a GitHub account connected in Connectors, Workstreams SHALL list the open pull requests that wait on the person: those that ask for their review, directly or through a team, and their own that have changes requested, failing checks or a merge conflict, or are approved or ready to merge. One that names a listed issue SHALL appear under that issue. The others SHALL appear in the workstream their repository belongs to, or else in a row for the repository, in the workspace that claims it or in the one the person sends the account's items to. A pull request SHALL be listed once.

The tab SHALL ask the person to connect a tool only when neither a tracker nor a GitHub account is connected. When GitHub is the only connected tool, the rows SHALL start open.

#### Scenario: Only GitHub is connected
- **WHEN** a person without Linear or Plane connects GitHub, and a colleague has asked for their review
- **THEN** Workstreams shows the repository with that pull request and `Review by you`, and offers no tool to connect

#### Scenario: Nothing waits
- **WHEN** GitHub is the only connected tool, and no open pull request waits on the person
- **THEN** the tab says so, and says what would show up there

#### Scenario: It is someone else's turn
- **WHEN** the person's own pull request is a draft, waits only for another person's review, or had changes requested by someone who was asked again since
- **THEN** it is not listed for the GitHub account

#### Scenario: GitHub is disconnected
- **WHEN** the person disconnects GitHub while its pull requests are being read
- **THEN** its pull requests leave open windows at once, and the read that was under way asks GitHub nothing more and brings none back

#### Scenario: GitHub has not worked out yet what can be merged
- **WHEN** GitHub answers for one of the person's own pull requests that it does not know that yet
- **THEN** it is asked again a few seconds later, and one that was listed before does not leave the list meanwhile
