## MODIFIED Requirements

### Requirement: A Ready Build For Every Version Of T3
While the repository's variable `T3_BUILDS` is `on`, GitHub's machines SHALL look for versions of T3 without a current build, among every stable one from 0.1.16 on and the 20 newest nightlies. A look SHALL come with every change of `main`, whenever GitHub's clock starts one, and when a person asks. The clock is set to every half hour, but GitHub can be hours late with it or leave some out, so no time SHALL be promised. The machines SHALL build T3's interface with Dusk in it from the tag of that version and publish it. A build is current while what Dusk adds has not changed. When it changed, the two newest stable versions and the four newest nightlies SHALL come before the others.

#### Scenario: A new version of T3
- **WHEN** T3 has brought out a version and its app can be downloaded
- **THEN** the next look finds it and starts its build, which lies in the release once it was tried

#### Scenario: The clock does not come
- **WHEN** GitHub's clock is late and `main` changes, whatever the change is
- **THEN** that change brings a look

#### Scenario: Nothing to do
- **WHEN** every version has a current build
- **THEN** the look ends in seconds, starts no run and changes nothing

#### Scenario: Switched off
- **WHEN** `T3_BUILDS` is not `on`
- **THEN** no run starts by itself, and one that a person starts leaves its builds with the run and publishes nothing

### Requirement: A Version That Does Not Fit
A version where the entry has no place SHALL be named as unfit with one plain line. One that fails in another way SHALL be tried three times first, at least half an hour apart, and after that once a day, also before anything was published. It SHALL be tried again when what Dusk adds changed, or when a person asks. A run where GitHub had no machine to build or to try on Linux SHALL count as if there had been none, however often that happens. One issue SHALL name all of them, the same one each time, and SHALL be closed when none is left. The run itself SHALL NOT fail for it. Words of other people's code SHALL stand in the issue as plain text, without any address.

#### Scenario: T3 moved the place
- **WHEN** a version of T3 has changed where the entry goes
- **THEN** the list says so in one line, the issue is open, and every other version is built as usual

#### Scenario: GitHub has no machine
- **WHEN** GitHub gives up looking for a machine to build a version or to try it on Linux, for the fifth time
- **THEN** the version is neither counted as tried nor named as unfit, no issue is opened, and the next look starts it again
