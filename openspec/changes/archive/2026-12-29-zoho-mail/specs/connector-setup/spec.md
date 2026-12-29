## MODIFIED Requirements

### Requirement: Outlook Is Its Own Tool
Outlook SHALL have its own name and logo, and SHALL NOT stand for Zoho Mail, which is a tool of its own beside it. Connections, routes, dismissed hints, rules, messages and cards stored under the former shared entry SHALL keep working as Outlook, and none of them SHALL become Zoho Mail's.

#### Scenario: An older connection
- **WHEN** an install holds a Microsoft connection made as "Outlook / Zoho Mail"
- **THEN** after the upgrade it shows as Outlook, still connected, and its messages are read and answered as before
- **AND** Zoho Mail stands beside it, not connected

#### Scenario: A sign-in card from before the change of name
- **WHEN** the person was done with the card that asks to sign in to "Outlook / Zoho Mail", or gave it a priority
- **THEN** the card stays done and keeps that priority after the update, under the name Outlook
