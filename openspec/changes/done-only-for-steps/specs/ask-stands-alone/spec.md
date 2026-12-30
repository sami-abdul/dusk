## ADDED Requirements

### Requirement: Done reports a step
Without a plan reading, the list, open card and keyboard SHALL omit "Done" when the first step asks only for words, a choice or a yes. A choice SHALL require words. A simple request for a yes or a go SHALL offer "Yes" when safe and the server SHALL accept it. Real steps and unclear cases SHALL keep their existing buttons and sensitive items SHALL keep their extra checks.

#### Scenario: A value and a real step
- **WHEN** one item says "A day for the test." and the next says "Set the date on the server to UTC"
- **THEN** only the second offers "Done"

#### Scenario: Permission or a choice
- **WHEN** the agent asks for "Your yes to the wording." or "Confirm 9 am or 9 pm for the call."
- **THEN** only the first offers "Yes" and neither offers "Done"
