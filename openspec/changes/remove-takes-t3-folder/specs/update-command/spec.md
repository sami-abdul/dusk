## MODIFIED Requirements

### Requirement: Removal names the interface in T3
Removal SHALL delete Dusk's copy of T3's interface only in the marked default folder, with confirmation and an exclusive lock, when T3 reports that it uses something else and no other copy of Dusk shares the folder. It SHALL leave T3's own files alone.

#### Scenario: T3 uses another interface
- **WHEN** T3 has gone back to its own interface or uses a different folder
- **THEN** the list before confirmation names the default folder with its size
- **AND** after confirmation removal checks again and takes away the files Dusk made there

#### Scenario: Dusk in T3
- **WHEN** T3 uses the interface or its choice cannot be read
- **THEN** the folder stays and the final list tells the person to choose View > Restore Bundled Frontend on this computer before deleting the folder

#### Scenario: Another copy or build needs the folder
- **WHEN** another copy shares the settings or a run of the interface command holds its lock
- **THEN** removal leaves the folder alone and names it

#### Scenario: No ownership
- **WHEN** the folder is a link, has no marker or was chosen elsewhere with `--folder`
- **THEN** removal leaves it alone

#### Scenario: The system refuses deletion
- **WHEN** a file in the interface folder cannot be deleted
- **THEN** the command removes the rest of Dusk and reports the folder and the reason

#### Scenario: More than one T3 data folder
- **WHEN** a named or usual T3 settings file selects any part of the interface folder, including through a link, or cannot be read
- **THEN** the folder stays even if another T3 uses a different interface
- **AND** a missing settings file at a usual location does not override a known choice elsewhere

#### Scenario: T3 uses a server
- **WHEN** T3 has selected a server address for its interface
- **THEN** this choice needs no local interface folder

#### Scenario: A personal file in a build
- **WHEN** removal finds a file in the build that Dusk did not put there
- **THEN** the folder stays and the command names that file without telling anyone to delete it

#### Scenario: T3 has never switched interfaces
- **WHEN** T3's data folder has one of T3's own files and no desktop settings file
- **THEN** removal counts that profile as using the bundled interface
- **AND** a named folder with neither settings nor a marker leaves the choice unknown
