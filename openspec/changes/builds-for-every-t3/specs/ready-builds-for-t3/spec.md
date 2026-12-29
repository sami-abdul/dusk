## ADDED Requirements

### Requirement: A Ready Build For Every Version Of T3
While the repository's variable `T3_BUILDS` is `on`, GitHub's machines SHALL look every 30 minutes for versions of T3 without a current build: every stable one from 0.1.16 on and the 20 newest nightlies. They SHALL build T3's interface with Dusk in it from the tag of that version and publish it. A build is current while what Dusk adds has not changed. When it changed, the two newest stable versions and the four newest nightlies SHALL come before the others.

#### Scenario: A new version of T3
- **WHEN** T3 has brought out a version and its app can be downloaded
- **THEN** a tried build for it lies in the release within the hour

#### Scenario: Nothing to do
- **WHEN** every version has a current build
- **THEN** the look ends in seconds, starts no run and changes nothing

#### Scenario: Switched off
- **WHEN** `T3_BUILDS` is not `on`
- **THEN** no run starts by itself, and one that a person starts leaves its builds with the run and publishes nothing

### Requirement: Tried In The Real App
A build SHALL be published only after its packed archive worked in T3's real desktop app of the same version on Linux, and for a stable version also on a Mac. It works when the entry is there, a made-up page of Dusk answers in it, the number of open requests shows, a thread opens, and T3's window reports no error that it does not report with its own interface.

#### Scenario: A build that breaks T3
- **WHEN** the window with the build reports an error that T3's own interface does not
- **THEN** that build is not published

### Requirement: What Is In A Build
Each archive SHALL hold the interface with `index.html` at its root, T3's license, the licenses of the packages in it, Dusk's license, the text of each license that one of these refers to, and a page that says what it is, that it is unofficial, from which commits it was built and what was left out. It SHALL hold no link, no source map, no path of the machine that built it and no address of a Dusk.

#### Scenario: Looking into an archive
- **WHEN** a person unpacks an archive
- **THEN** they find who made what, under which license, and where its source is

### Requirement: Nothing In It That Nobody May Hand On
No build SHALL hold the 3D models of T3's device view, whose source list says that no license to hand them on has been established. This SHALL hold for the ready builds and for one that a person makes on their own computer. An archive with a 3D model in it SHALL be refused. T3's device view SHALL show each device as it shows one without a model.

#### Scenario: An iPhone in T3's device view
- **WHEN** a person opens the view of an iPhone that T3 has a model for
- **THEN** it opens flat like every other device, its 3D view shows the plain shape that T3 draws itself, and nothing is reported as wrong

### Requirement: One Version For Each Run
The look SHALL start one run for each version that is due, and SHALL start none for a version that is under way. It SHALL have no right to change the repository, and SHALL run nothing but this repository's own code. At most four versions SHALL be built at once. A run SHALL take no file of another run, and SHALL ask T3's repository again which commit the version is before it publishes.

#### Scenario: A build that writes over others
- **WHEN** the code of one version writes files for another version into its run
- **THEN** nothing of them is published, and the other version's build is as it was

#### Scenario: A person asks for many
- **WHEN** a person asks for `stable:3 nightly:10`
- **THEN** each of these versions gets a run of its own, and four work at a time

### Requirement: Other People's Code Has No Rights
The jobs that build and try SHALL have no secret and no right to change the repository. The one job that writes SHALL run nothing out of an archive, and SHALL check each name, size and checksum itself.

#### Scenario: A build that lies
- **WHEN** a build names another version, another commit or a file that is not one of ours
- **THEN** nothing of it is published

### Requirement: The List Is Never Ahead Of The Files
Archives SHALL be uploaded before `builds.json` and `dusk.json`, which name them, and an archive SHALL never change under its name. A build that another run published SHALL stay. Stable versions SHALL stay, nightlies beyond the newest 20 SHALL go, and only files that this workflow made SHALL be taken away. A file that a person put there SHALL never be deleted.

#### Scenario: Cut off in the middle
- **WHEN** a run ends after it uploaded an archive and before it wrote the list
- **THEN** the list still names only files that are there, and the next run goes on, also with nothing to build

### Requirement: A Lost List Stops Everything
When `builds.json` is missing or cannot be read while archives lie in the release, no version SHALL be built and nothing in the release SHALL change. The issue SHALL say so, and how to put it right.

#### Scenario: Somebody deleted the list
- **WHEN** `builds.json` is gone and the archives are there
- **THEN** every archive stays, the issue says what happened, and the next look after the list is back goes on and closes the issue

### Requirement: A Version That Does Not Fit
A version where the entry has no place SHALL be named as unfit with one plain line. One that fails in another way SHALL be tried three times first, and after that once a day, also before anything was published. It SHALL be tried again when what Dusk adds changed, or when a person asks. One issue SHALL name all of them, the same one each time, and SHALL be closed when none is left. The run itself SHALL NOT fail for it. Words of other people's code SHALL stand in the issue as plain text, without any address.

#### Scenario: T3 moved the place
- **WHEN** a version of T3 has changed where the entry goes
- **THEN** the list says so in one line, the issue is open, and every other version is built as usual

### Requirement: The Listing For The Public Directory
The release SHALL hold `dusk.json`, a description by the directory's schema with at most 32 builds and the newest stable one as its default. Its first lines SHALL say that it is unofficial and that it needs a Dusk that runs. Nothing SHALL be sent to the directory by a workflow or a script.

#### Scenario: The directory's own tool
- **WHEN** a person installs from the address of `dusk.json` with the directory's tool
- **THEN** it takes the build for their exact version and accepts it
