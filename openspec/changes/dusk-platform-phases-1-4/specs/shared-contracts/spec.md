## Purpose
Gives the server, the web app and the later phases one definition of the data they exchange, together with the pure rules that both sides must apply in exactly the same way.

## ADDED Requirements

### Requirement: One Definition per Shared Contract
Types that cross the API SHALL be defined once in the shared package: inbox cards, workspaces, decisions, card actions, live events, T3 environments and routes, onboarding state, connectors, tracker workstreams, contexts and host capabilities. Modules that held these types before SHALL re-export them, so existing imports keep working. Each phase SHALL keep its contracts in its own file, and a draft contract SHALL be replaced by the one its phase built, leaving no unused type behind. Request shapes that only the server reads MAY stay in the server.

#### Scenario: Older import path
- **WHEN** code imports a card type or a queue helper from the path it used before the shared package existed
- **THEN** it compiles and gets the shared definition

#### Scenario: Clean checkout
- **WHEN** `pnpm install` is followed by `pnpm typecheck`, `pnpm test` or `pnpm build` in a new checkout
- **THEN** the shared package is built first and the command passes with no manual step

#### Scenario: Server answers with a phase contract
- **WHEN** the server answers an environments, onboarding, connectors, workstreams or contexts request
- **THEN** the body has the shared type, and the onboarding state passes the shared schema unchanged

### Requirement: Validation at Trust Boundaries
The shared package SHALL provide runtime schemas for the environment, onboarding, workstream, context and dashboard contracts. The schemas SHALL drop fields they do not know, and SHALL be loaded through their own entry point so that the browser does not download the validation library unless it uses it. A route address SHALL be a bare HTTP or HTTPS origin with no path, query, fragment or credentials.

#### Scenario: Token attached by mistake
- **WHEN** an environment or onboarding record that carries an extra token field is parsed
- **THEN** the parsed record does not contain the token

#### Scenario: Connector list
- **WHEN** the server lists connectors
- **THEN** no item carries a token, secret or credential field

#### Scenario: Server output matches the contract
- **WHEN** the server builds a dashboard snapshot
- **THEN** the snapshot passes the shared schema

#### Scenario: Web bundle
- **WHEN** the web app is built without importing a schema
- **THEN** no emitted file contains the validation library

### Requirement: Identical Rules on Both Sides
Queue ordering, badge counts, the hashes that guard decisions, questions and drafts, the merging of setup drafts, workspace renames and merges, and the rule for valid T3 MCP server names SHALL come from the same pure functions in the server and the browser. The hashes SHALL equal those stored by earlier versions.

#### Scenario: Answer stored before the upgrade
- **WHEN** a decision answered by an earlier version is read after the upgrade
- **THEN** its stored hash still matches and the decision stays answered

#### Scenario: Question changed while the operator was reading
- **WHEN** the browser sends the hash of a question set that has since changed on the server
- **THEN** the two hashes differ and the stale answer is refused

#### Scenario: Workspace merges previewed in setup
- **WHEN** the operator renames and merges workspaces on the import screen
- **THEN** the browser shows the same workspaces the server saves

#### Scenario: T3 server name with a scope
- **WHEN** setup records a T3 MCP server named with `@` and `/`, such as `@team/docs`
- **THEN** both the onboarding contract and the connectors platform accept the name
