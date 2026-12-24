## ADDED Requirements

### Requirement: The Model Tidying Starts With
Until the person picks a model, a plan SHALL start with one model on medium effort: Claude Opus 5.6 on a Claude plan and GPT-6.3-Astra on a Codex plan. A plan that lacks it SHALL start with the newest model of the same family that T3 lists for the plan, and with a kind of it, such as a mini, only when T3 lists nothing else of the family. A plan without that family SHALL start with the model T3 marks as the plan's default, or with the first one listed. A model that takes no medium effort SHALL start on its own default level. The card SHALL name the model and the level. The same model and level SHALL serve when tidying moves to a plan the person did not pick. A model and a level that the person picked SHALL stay as they are.

#### Scenario: Plan with the model
- **WHEN** T3 lists Claude Fable 5.2, Opus 5.6, Sonnet 5.6 and Haiku 5.5 for a plan
- **THEN** its card says "Claude Opus 5.6 · Medium effort"

#### Scenario: Plan with an older model of the family
- **WHEN** T3 lists GPT-6.2-Sol, GPT-6.1-Astra and GPT-6.2-Astra for a Codex plan
- **THEN** its card says "GPT-6.2-Astra · Medium effort"

#### Scenario: Plan without the family
- **WHEN** T3 lists GPT-6.1-Terra and GPT-6.2-Sol for a Codex plan and marks GPT-6.2-Sol as the default
- **THEN** its card says "GPT-6.2-Sol · Medium effort"

#### Scenario: The person's own pick
- **WHEN** tidying runs on Claude Haiku 5.5 with low effort because the person picked that
- **THEN** its card and every run keep that model and that level

### Requirement: Room Is That of the Model on the Card
The room a card shows, and whether tidying can run on that plan, SHALL go by the limits that count for the model on the card: those of the plan as a whole, and the week that T3 counts for this model alone. A used-up week of another model SHALL NOT count, nor SHALL a limit on spending beside the plan while the plan has limits of its own. A limit that has reset since T3 read it SHALL count as unused.

While the model a plan starts with has no room and another model of the plan has some, the plan SHALL start with that other one, the next in T3's list first. A model picked under "Change model" SHALL show its own room at once. When only that model is out of room, the card SHALL say so, and SHALL NOT call the plan out of room. When no other plan can tidy meanwhile, the card in Needs You SHALL say that another model of the plan has room and lead to where it is picked. A pick SHALL close that card at once.

Health SHALL go by the same limits. The plan picked for tidying is out of room there only while the model picked has none, and the button then says "Pick another model". A plan in Health's list SHALL show what is left of the plan as a whole, and SHALL say when some of its models have less.

#### Scenario: Another model's week is full
- **WHEN** T3 says a Claude plan has used 45% of its week and 100% of the week for Fable
- **THEN** its card says "Claude Opus 5.6 · Medium effort" and "55% left", and tidying can run on it

#### Scenario: The week of the first model is full
- **WHEN** the week for Opus is used up and the plan as a whole has 55% left
- **THEN** its card offers Claude Sonnet 5.6 with "55% left"

#### Scenario: The picked model is out of room
- **WHEN** the person picks Claude Fable 5.2 under "Change model" and its week is used up until Sunday
- **THEN** the card says "This model is out of room" and when it has room again, and tidying uses another of the person's plans until then

#### Scenario: Health while another model's week is full
- **WHEN** tidying runs on Claude Opus 5.6, 45% of the plan's week is used and the week for Fable is used up
- **THEN** Health does not list the plan as something that needs a look
- **AND** the row of the plan says "Up to 55% left" and that some of its models have less

#### Scenario: The whole plan is full
- **WHEN** the five hours of the plan are used up
- **THEN** the card says "Out of room" and when it has room again, for every model
