## ADDED Requirements

### Requirement: Plain Http On A Home Network Needs A Yes
A pairing link, or an address with a code, that leads to a plain http address on a private network SHALL be refused before anything is sent there, with a mark that the person may decide. Setup and Connections SHALL then ask in place of the refusal: "This network is not encrypted. Others on it could read along or use this connection. Connect anyway?" The button that sends nothing SHALL have the focus, and Enter in the field SHALL NOT go on. After the yes, that same link SHALL go to that address.

The yes SHALL count for that one address of that one machine and SHALL be kept with it, so the machine is connected again after a restart. Another link SHALL ask again. An address of plain http that T3 names for the machine later SHALL NOT be used by it, neither for the session nor for a renewal.

Everything else that is refused SHALL stay refused, with a yes as well: plain http outside a private network, plain http for T3 Connect, a name that leads to an address outside a private network, and a link without its code. Plain http on Tailscale SHALL still leave over Tailscale alone. The field for several links SHALL keep such a link and say why, because one question cannot stand for several addresses.

#### Scenario: A link of the home network
- **WHEN** the person pastes a link to `http://192.168.1.20:3773` and presses Pair
- **THEN** the question shows with its first button in focus, and nothing has been sent to that address

#### Scenario: Connect anyway
- **WHEN** the person presses `Connect anyway`
- **THEN** that machine is connected over that address, and is again after a restart

#### Scenario: Not after all
- **WHEN** the person presses the other button, or changes the link
- **THEN** the question goes away, the field keeps what it holds, and nothing is sent

#### Scenario: A name that leads elsewhere
- **WHEN** the person says yes to `http://studio.local:3773`, and that name leads to an address outside a private network
- **THEN** the link is refused, and nothing is sent

#### Scenario: Several links at once
- **WHEN** one of several links leads to plain http on a home network
- **THEN** the others are connected, and that one stays in the field with the reason
