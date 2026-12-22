# machine-workspace-edits Specification

## Purpose
How setup shows and saves the operator's edits to workspaces that come from machines, so a machine and a project of the same name stay apart.

## Requirements

### Requirement: Edits To Machine Workspaces Saved Before The Upgrade
Setup's step 3 SHALL show and edit saved workspace choices through one translation, so a rename, merge or split of a machine workspace whose choice was saved under its former plain ID takes effect.

#### Scenario: Split an old merge
- **WHEN** two machines were merged under their plain IDs and the user splits them on step 3
- **THEN** both machines show as separate workspaces and the saved choices hold no merge

#### Scenario: Restore the suggested name
- **WHEN** a machine was renamed under its plain ID and the user restores its suggested name
- **THEN** the machine shows the suggested name and no rename is saved

### Requirement: Old Machine Choices Stay With The Machine
When a complete scan holds only machine workspaces and shows a machine whose choice was saved under its plain ID, setup SHALL save the choice under the machine's own ID. With project workspaces in the scan, setup SHALL NOT save such a translation on its own. A choice whose plain ID a project has SHALL stay with the project.

#### Scenario: A project of the same name turns up later
- **WHEN** a machine choice was saved under the machine's own ID and a later scan also finds a project with the machine's plain ID
- **THEN** the choice stays on the machine and the project shows its suggested name

#### Scenario: Projects in the scan
- **WHEN** a scan holds projects and a machine whose choice was saved under its plain ID
- **THEN** the list shows the choice on the machine, and setup saves nothing until the user edits
