## MODIFIED Requirements

### Requirement: Native T3 Runtime Request Collection and Distinct Presentation
Command Inbox SHALL collect pending T3 `secret_request`, `user_input_request`, and `approval_request` turn items from user-opened non-excluded threads, SHALL recover uniquely matching public authorization URLs via sanctioned T3 inspection when masked in history, SHALL auto-resolve cards once their T3 turn item completes or cancels, and SHALL show and answer each of them in a form of its own, never as a chat reply. `one-kind-of-card` says how.

#### Scenario: Pending T3 sign-in secret request surfaces in Needs You and Workstreams
- **WHEN** an active T3 thread pauses on a pending `secret_request` with a device code and sign-in URL
- **THEN** Command Inbox displays an open Urgent card with the device code copy control, sign-in link, and T3 deep-link, marks the owning workstream blocked on the operator, and closes the card once the turn item completes in T3
