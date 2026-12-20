## MODIFIED Requirements

### Requirement: Out-of-Band Connector, Host, and Subscription Health
The system SHALL monitor connector freshness, host health checks, `t3-watch` status, and subscription usage independently of T3 threads, for each of these sources that the host provides, and SHALL surface broken items immediately as high-priority inbox cards. A source the host never had SHALL NOT raise a health check or an alert.

#### Scenario: Broken connector raises an immediate alert card
- **WHEN** a monitored connector or subscription transitions to `broken`, `stale`, or `can_serve: false`
- **THEN** the health strip turns crimson for that item, an `open` alert card appears at the top of `Needs You`, and a Tier-1 Web Push notification is sent once per failure episode

#### Scenario: Host without quota readings or the watch bridge
- **WHEN** the server runs on a host that has no quota readings, no `t3-watch` and no vault
- **THEN** Health shows the host's own resources and no fault for the missing sources

#### Scenario: Host without the history reader
- **WHEN** the kit's `t3-history` command is not installed on the host
- **THEN** Health shows no history-reader or runtime-request fault and no repair card appears, and once the command is installed and fails, one urgent alert is raised

#### Scenario: Tracker not configured
- **WHEN** Linear or Plane has no settings on the host
- **THEN** no Health row or warning counts it

### Requirement: Local Hold-to-Talk Voice Transcription
The system SHALL transcribe browser-recorded audio locally on the host using `faster-whisper` and populate the active card's reply composer without sending audio to external cloud APIs. On a host where local transcription is not installed, the system SHALL turn dictation off, say so, and keep typed replies working.

#### Scenario: Voice reply populates composer for review
- **WHEN** the operator holds Space or the microphone button, speaks a reply, and releases
- **THEN** the audio is transcribed locally by `faster-whisper` and inserted into the card's reply input for review or immediate dispatch

#### Scenario: Dictation is not installed
- **WHEN** local transcription is not installed on the host
- **THEN** the microphone button is disabled and says that voice is not set up on this host, holding Space does nothing, and an audio upload is answered with 503 and the same explanation
