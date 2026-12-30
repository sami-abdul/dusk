## ADDED Requirements

### Requirement: Done reports a step
Without a plan reading, the list, open card and keyboard SHALL omit "Done" when the first step asks only for words, a choice or a yes. A choice SHALL require words. A simple request for a yes or a go SHALL offer "Yes" when safe and the server SHALL accept it. Real steps and unclear cases SHALL keep their existing buttons and sensitive items SHALL keep their extra checks.

#### Scenario: A value and a real step
- **WHEN** one item says "A day for the test." and the next says "Set the date on the server to UTC"
- **THEN** only the second offers "Done"

#### Scenario: Permission or a choice
- **WHEN** the agent asks for "Your yes to the wording." or "Confirm 9 am or 9 pm for the call."
- **THEN** only the first offers "Yes" and neither offers "Done"

#### Scenario: The answer goes elsewhere
- **WHEN** a person must answer somebody else, set a date in a calendar or confirm a booking with a hotel
- **THEN** the item retains "Done", even if it mentions a value or an alternative

#### Scenario: Permission and a second question
- **WHEN** an agent asks for the go-ahead and also asks which option to use
- **THEN** the item asks for words without offering "Yes"

#### Scenario: A task link with a hidden address
- **WHEN** the page shows the task number and "your yes to the wording" without the hidden address
- **THEN** the server checks the same words for permission and still checks the original item for changes
