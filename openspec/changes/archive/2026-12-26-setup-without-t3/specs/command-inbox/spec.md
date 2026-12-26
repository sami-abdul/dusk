## ADDED Requirements

### Requirement: An Inbox With Nothing Connected Says So
While neither a T3 nor a tool is connected, nothing can come in, and an Inbox without open cards SHALL NOT say that the person is caught up. It SHALL say in one sentence that nothing is connected yet and what brings something in, with two buttons: one gets T3 Code and one opens the tools in Settings. While T3 is there and was never opened, it SHALL say to open it in place of getting it. A page that is open on another computer than the one Dusk runs on SHALL name the computer that T3 belongs on. The list beside it SHALL say that nothing is connected. As soon as a T3 or a tool is connected, and as soon as the last one is gone, every open page SHALL show the words that are true then, without a reload.

#### Scenario: Setup without T3 and without a tool
- **WHEN** somebody goes through setup without T3 and connects no tool
- **THEN** the Inbox says `Nothing is connected yet`, with `Get T3 Code` and `Connect a tool`

#### Scenario: A tool is connected
- **WHEN** they connect GitHub and nothing there waits for them
- **THEN** the Inbox says that they are caught up, also in a page that was open before

#### Scenario: On a phone
- **WHEN** Dusk runs on "Studio" and the page is open on a phone
- **THEN** the Inbox says to connect T3 on Studio, or a tool
