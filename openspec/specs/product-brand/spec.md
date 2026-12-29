# product-brand Specification

## Purpose
Keeps the product's name, links, colours and logo in one place, so that the working name can change later without a search through the code and without disturbing data already stored on a host.

## Requirements

### Requirement: Single Source for Product Identity
The product name, short name, tagline, description, links, theme colours and logo geometry SHALL be defined in one module that the server and the web app both read. The page title, install manifest, service worker, push notifications, server messages and every visible label SHALL take the name from that module.

#### Scenario: The product is renamed
- **WHEN** the name in the brand module changes and the app is built again
- **THEN** the built page title, install manifest, service worker and app shell show the new name, with no other source file edited

#### Scenario: Someone writes the name out by hand
- **WHEN** a visible string in the web or server source spells out the product name or the earlier name
- **THEN** `pnpm test` fails and names the file

### Requirement: Sunset-Crescent Logo
The app SHALL use one logo, the sunset crescent: a disc filled with a conic sunset gradient, with an off-centre round opening through which the background shows. The sidebar, the browser tab icon and the install icons SHALL share its geometry and colours.

#### Scenario: Logo beside the product name
- **WHEN** the sidebar shows the logo next to the product name in the light or the dark theme
- **THEN** the opening shows the surface behind it, and a screen reader announces the name once

#### Scenario: App installed on a phone
- **WHEN** a phone applies its own mask to the 192 px or 512 px install icon
- **THEN** the whole crescent stays visible on an opaque background

### Requirement: Placeholder Links Stay Hidden
Product links SHALL point at a reserved example domain until real ones exist, and the app SHALL NOT show or open a link that is still a placeholder.

#### Scenario: No documentation site yet
- **WHEN** the documentation link is still a placeholder
- **THEN** the app shows no documentation link

### Requirement: Internal Identifiers Survive a Rename
Browser storage keys, the session cookie, the database file, environment variables, the service unit and the `~/.config/command-inbox` folder SHALL keep their names when the product name changes. A settings file missing from `~/.config/command-inbox` SHALL be looked up in `~/.config/dusk`.

#### Scenario: Existing host upgrades
- **WHEN** a host that already has `~/.config/command-inbox/workspaces.json` runs the new version
- **THEN** it loads the same settings, theme choice, unsent drafts, session and database with no migration step

#### Scenario: New host uses the new folder
- **WHEN** only `~/.config/dusk/workspaces.json` exists
- **THEN** the server loads it

#### Scenario: Both folders hold the same file
- **WHEN** `workspaces.json` exists in both folders
- **THEN** the server uses the one in `~/.config/command-inbox`
