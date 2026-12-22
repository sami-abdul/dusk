## ADDED Requirements

### Requirement: A packaged server trusts only its own pages

The server SHALL accept browser requests only from its own origins and its configured remote address. It SHALL accept the dev server's origins only when the dev script opts in explicitly, whatever `NODE_ENV` holds.

#### Scenario: A page on the dev port while packaged

- **WHEN** the server was started without the dev opt-in and a request carries the origin `http://127.0.0.1:8475`
- **THEN** the server answers 403 to reads, writes and the event stream, and CORS grants that origin nothing

#### Scenario: Development

- **WHEN** `pnpm dev` starts the server
- **THEN** the Vite dev server on port 8475 can call the API

### Requirement: No network bind without a token

The server SHALL refuse to start on an address other than loopback unless an access token is set.

#### Scenario: Bound to every interface with no token

- **WHEN** the host is `0.0.0.0` and `COMMAND_INBOX_API_TOKEN` is not set
- **THEN** the server does not start and names the setting to add

### Requirement: The Mac service script touches only its own job

`scripts/keep-running.sh` SHALL read which plist launchd loaded its label from before it stops a job, and SHALL refuse when that is not the plist it wrote. When launchd will not stop the job, it SHALL report a failure and keep the plist.

#### Scenario: Another job holds the label

- **WHEN** a job with the same label was loaded from another plist
- **THEN** install and uninstall leave it running and name its plist

#### Scenario: launchd refuses to stop the job

- **WHEN** uninstall runs and `launchctl bootout` fails
- **THEN** the script exits with an error and the plist stays in place
