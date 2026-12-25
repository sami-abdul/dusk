## ADDED Requirements

### Requirement: Every Place Reads Markdown the Same Way
Wherever the app shows words that an agent, a person or a tool wrote, it SHALL read them as Markdown with one reader and SHALL NOT show the marks themselves. A place that holds a whole text SHALL draw it as a page. A place that holds one line SHALL show the words only: a list, a table, a heading and a block of code become part of that line, a link shows its label, and a picture shows its description or else its file name. An alert and the names that a screen reader speaks SHALL say the same words. A mark that was left open SHALL count as closed where the text was cut, and else at the end of its line. Signs that belong to a path, a name, a number, a sum or code, or that stand in the place of a secret, SHALL stay, also inside of bold words and in the label of a link, because the words would say something else without them. What is stored, what a person types and what an agent will receive SHALL stay as it was written.

#### Scenario: A question with marks
- **WHEN** an agent asks "Approve **the new prices** in `prices.csv`, see [the plan](https://plan.example)"
- **THEN** the row in the list, the title of the card, the notice and the alert on a locked phone say "Approve the new prices in prices.csv, see the plan"

#### Scenario: Cut in the middle of a mark
- **WHEN** a line was cut to "Approve **the new pri…"
- **THEN** it shows "Approve the new pri…"
- **AND** a line made of two such texts, "Launch of **the sh…: approve **the new pri…", shows "Launch of the sh…: approve the new pri…"

#### Scenario: A list in one line
- **WHEN** a question is followed by a list with the points "Blue" and "Green"
- **THEN** a place that holds one line shows "Which colour? Blue, Green"

#### Scenario: A numbered list keeps its numbers
- **WHEN** a message lists `1. Defer for now.`, an empty line, and then `1. Move to Tuesday.`, `2. Move to Tuesday.`, `3. Move to 31 Dec.`, or skips numbers as `3.`, `4.`, `7.`
- **THEN** every item shows its own number from the text, also in nested lists, while a list of more than one item where every line starts with `1.` is counted in order

#### Scenario: No mark
- **WHEN** a line says `src/**/*.ts`, `dist/*, build/*`, `src/__tests__/a.ts`, `snake_case_name`, `2*30 and 4*15`, `HEAD~3..HEAD~1`, `create_user(**data)`, `C:\Users\dana\.cache`, `app:***@db.example`, `> 1 week` or `- 10%`
- **THEN** it shows as it was written

#### Scenario: A question that T3 waits on
- **WHEN** T3 asks a question whose choices and explanations hold marks
- **THEN** its form shows them as bold words, code and links, and so does what was answered

#### Scenario: A text that takes too long to read
- **WHEN** a text would take too long to read as Markdown
- **THEN** it shows as it was written, and the app stays quick
