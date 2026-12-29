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
