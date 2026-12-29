## ADDED Requirements

### Requirement: A Ready Build For Every Version Of T3
While the repository's variable `T3_BUILDS` is `on`, GitHub's machines SHALL look every 30 minutes for versions of T3 without a current build: every stable one from 0.1.16 on and the 20 newest nightlies. They SHALL build T3's interface with Dusk in it from the tag of that version and publish it. A build is current while what Dusk adds has not changed. When it changed, the two newest stable versions and the four newest nightlies SHALL come before the others.

#### Scenario: A new version of T3
- **WHEN** T3 has brought out a version and its app can be downloaded
- **THEN** a tried build for it lies in the release within the hour

#### Scenario: Nothing to do
- **WHEN** every version has a current build
- **THEN** the run ends after its first step and changes nothing

#### Scenario: Switched off
- **WHEN** `T3_BUILDS` is not `on`
- **THEN** no run starts by itself, and one that a person starts leaves its builds with the run and publishes nothing

### Requirement: Tried In The Real App
A build SHALL be published only after its packed archive worked in T3's real desktop app of the same version on Linux, and for a stable version also on a Mac. It works when the entry is there, a made-up page of Dusk answers in it, the number of open requests shows, a thread opens, and T3's window reports no error that it does not report with its own interface.

#### Scenario: A build that breaks T3
- **WHEN** the window with the build reports an error that T3's own interface does not
- **THEN** that build is not published

### Requirement: What Is In A Build
Each archive SHALL hold the interface with `index.html` at its root, T3's license, the licenses of the packages in it, Dusk's license, and a page that says what it is, that it is unofficial, and from which commits it was built. It SHALL hold no link, no source map and no path of the machine that built it.

#### Scenario: Looking into an archive
- **WHEN** a person unpacks an archive
- **THEN** they find who made what, under which license, and where its source is

### Requirement: Other People's Code Has No Rights
The jobs that build and try SHALL have no secret and no right to change the repository, and SHALL leave no cache. The one job that writes SHALL run nothing out of an archive, and SHALL check each name, size and checksum itself.

#### Scenario: A build that lies
- **WHEN** a build names another version, another commit or a file that is not one of ours
- **THEN** nothing of it is published

### Requirement: The List Is Never Ahead Of The Files
Archives SHALL be uploaded before `builds.json` and `dusk.json`, which name them, and an archive SHALL never change under its name. A build that another run published SHALL stay. Stable versions SHALL stay, nightlies beyond the newest 20 SHALL go, and only files that this workflow made SHALL be taken away.

#### Scenario: Cut off in the middle
- **WHEN** a run ends after it uploaded an archive and before it wrote the list
- **THEN** the list still names only files that are there, and the next run goes on, also with nothing to build

### Requirement: A Version That Does Not Fit
A version where the entry has no place SHALL be named as unfit with one plain line. One that fails in another way SHALL be tried three times first, and again some hours later when it was a machine that gave no answer. It SHALL be tried again when what Dusk adds changed, or when a person asks. One issue SHALL name all of them, the same one each time, and SHALL be closed when none is left. The run itself SHALL NOT fail for it.

#### Scenario: T3 moved the place
- **WHEN** a version of T3 has changed where the entry goes
- **THEN** the list says so in one line, the issue is open, and every other version is built as usual

### Requirement: The Listing For The Public Directory
The release SHALL hold `dusk.json`, a description by the directory's schema with at most 32 builds and the newest stable one as its default. Its first lines SHALL say that it is unofficial and that it needs a Dusk that runs. Nothing SHALL be sent to the directory by a workflow or a script.

#### Scenario: The directory's own tool
- **WHEN** a person installs from the address of `dusk.json` with the directory's tool
- **THEN** it takes the build for their exact version and accepts it
