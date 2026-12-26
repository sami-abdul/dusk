## MODIFIED Requirements

### Requirement: Clean Start on a New Machine
`pnpm start` SHALL refuse to run on Node.js older than 24 with one plain message naming the version it needs, and the root package SHALL declare that version. pnpm 10, 11 and 12 SHALL install the workspace without stopping on a build script. The README SHALL need no pnpm. The page about building by hand SHALL give a pnpm install step that works on Node.js 24 and later, including releases that ship without Corepack, and needs no `sudo`. pnpm 12 SHALL NOT end an install with a package awaiting approval. A fresh install with only T3 Code SHALL start without errors, open setup by itself, raise no alert or card about tools that only some hosts have, and show no partial-coverage banner when the history reader is absent.

#### Scenario: Old Node.js
- **WHEN** the operator runs `pnpm start` on Node.js 22
- **THEN** the process exits with a message that Node.js 24 or newer is needed, and no stack trace

#### Scenario: Node.js without Corepack
- **WHEN** a person builds by hand on Node.js 26, as `docs/running.md` says
- **THEN** pnpm installs, the workspace builds, and the app starts

#### Scenario: Node.js installed for the whole system
- **WHEN** Node.js came from the nodejs.org installer, a Linux package or a tarball under `/usr/local`, and a person installs pnpm as `docs/running.md` says
- **THEN** pnpm installs under the operator's own home folder without `sudo`

#### Scenario: Install on pnpm 12
- **WHEN** the operator runs `pnpm install` with pnpm 12
- **THEN** the install ends with no package awaiting approval

#### Scenario: Fresh machine
- **WHEN** the server starts with an empty home folder, a local T3 server and none of the kit's tools
- **THEN** it logs no error, setup opens by itself, the health checks mention none of the missing tools, and the history reader is never started
