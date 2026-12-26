## ADDED Requirements

### Requirement: What A Build Fetches Goes With Dusk
What Dusk fetches for its builds SHALL lie in its own folder: the packages, what the registry says about them, and a pnpm when this computer has none that is new enough. It SHALL stay there when an old version is deleted, so the next update fetches only what changed. A removal SHALL take all of it along, and the install SHALL NOT say that something of it stays outside.

A copy whose packages lie outside already, because an earlier version or a build by hand put them there, SHALL go on with that folder. Its removal SHALL leave it, name it, name the pnpm that npm fetched for that copy too, and say that it cannot tell whether other projects use them. It SHALL give the size of these folders, but not when the builds use a pnpm of the person's own, because most of it can be theirs then. A folder of another program that cannot be read SHALL NOT end a removal.

#### Scenario: A computer without pnpm
- **WHEN** a person without pnpm installs Dusk, updates it and removes it
- **THEN** their home folder holds nothing of pnpm or npm that was not there before, and the removal names no packages

#### Scenario: A computer with pnpm
- **WHEN** a person whose own pnpm is version 10 or newer installs Dusk, updates it and removes it
- **THEN** the folders in which that pnpm keeps things for every project hold no more than before

#### Scenario: An update
- **WHEN** an update or an install deletes the versions that are no longer needed
- **THEN** the packages that were fetched stay for the next build

#### Scenario: A copy from before
- **WHEN** a version in the folder of Dusk was installed from a folder of pnpm outside it
- **THEN** the next build uses that folder too, and the removal names it and says that Dusk cannot tell whether other projects use it

#### Scenario: A copy that moved
- **WHEN** Dusk was moved, and the versions in it still name the packages in its old folder
- **THEN** the next build keeps its packages in the new folder
