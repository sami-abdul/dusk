## ADDED Requirements

### Requirement: The Removal Says What Becomes Of The Packages
The removal SHALL end with what it left of the packages that were fetched to build Dusk: the store of pnpm, and npm's copy of pnpm when the build used that. When Dusk knows that nothing else on the computer uses them, it SHALL give their size and one command that deletes them, and that command SHALL touch nothing else. When another project uses them, it SHALL name one that does and SHALL NOT give such a command. When it cannot know, it SHALL say that. To a person who has a pnpm that Dusk builds with, it SHALL give the command of pnpm that deletes only what no project uses.

#### Scenario: Nothing else uses them
- **WHEN** a person without pnpm removes Dusk, and pnpm was only ever used to build it
- **THEN** the last lines give the size of the packages and one command, and after that command no folder of pnpm or npm that Dusk caused is left

#### Scenario: npm was used for other things
- **WHEN** the same person used npm for something else too
- **THEN** the command names only the part of npm's folder with that pnpm

#### Scenario: Another project uses them
- **WHEN** pnpm noted another project in its store, and that project is still there
- **THEN** the removal names that project, and gives no command that deletes the store

#### Scenario: Dusk cannot know
- **WHEN** the person has a pnpm of their own, or the store does not say who used it
- **THEN** the removal says that it cannot tell whether other projects use the packages
