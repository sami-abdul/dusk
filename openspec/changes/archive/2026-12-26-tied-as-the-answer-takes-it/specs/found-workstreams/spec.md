## ADDED Requirements

### Requirement: Tied Entries Match What An Answer Takes
The question SHALL build the owner sides of each row and of each single thing with the same `sidesOf` rule that `answer.ts` uses, reading a row changed by the person through `was`. It SHALL name another entry or a single thing under `tied` only when at least one pair of their sides is of two owners and every such pair passes `areShared`, with the other row's threads as `by` for a single thing. It SHALL cut each entry's `tied` list to five only after dropping IDs that were not sent in the question.

#### Scenario: Several weak ties do not add up for a single thing
- **WHEN** a Contoso row has three repositories, a Boiler Shop row has six, one agent in the first Contoso repository has a pull request in the first Boiler Shop repository, and another agent in the second Contoso repository has a pull request in the second Boiler Shop repository
- **THEN** neither Boiler Shop repository appears under `tied` for the Contoso row, since each alone ties only one of three repositories

#### Scenario: A row over two owners does not offer a third client
- **WHEN** a row marked `both` holds `fabrikam-labs/api` and `boiler-shop/agents`, and an agent of `boiler-shop/agents` has a pull request in `contoso/shop`
- **THEN** the Contoso row does not appear under `tied` for the two-owner row, since its Fabrikam side has no tie to Contoso
- **AND** `boiler-shop/agents` alone can appear under `tied` for the Contoso row

#### Scenario: A row the person put together is read before their change
- **WHEN** the person merged a second owner's place into a row, and that added place has a pull request in a third client's repository
- **THEN** the third client does not appear under `tied` for that row

#### Scenario: Unsent ties do not crowd out sent ones
- **WHEN** an entry is tied to five places in a row that does not fit in the question and to one entry that does fit
- **THEN** the sent entry still appears under `tied`

### Requirement: Unknown Host Accounts Stay Out Of Group Names
When a repository belongs to a host whose sign-in name is unknown and its account goes out as a number, the question SHALL NOT send that account's name as the name of a found group. When the plan returns a name for a group whose name was kept out of the question, the answer SHALL keep the group's existing name, and SHALL NOT accept a numbered account stand-in as a name.

#### Scenario: Three repositories on another host
- **WHEN** the GitHub login is known and the person has three repositories under `gitlab.com/dana-r/*`, so the rules create a group named after that account
- **THEN** the question sends the repositories with a numbered account and omits the account's name from `groups`
- **AND** if the plan returns a name such as `Account 1` or another replacement name for that group ID, the group keeps its existing name
